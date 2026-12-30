/**
 * AP-REBUILD-01 C1: tables on a PDF page, found from where its text is printed: rows of text whose pieces line up in
 * columns with clear space between them. Pure geometry, no drawing: ruling lines are not read. A table whose rows cannot
 * be told apart is still reported, as one line of text per printed row (`reliable: false`), so its figures never run
 * together into a paragraph. Two columns of running text are not a table.
 */

/** A piece of printed text: its left and right edge, baseline, font size, font, and its line in the page's text. */
export type Fragment = { x0: number; x1: number; y: number; size: number; font: number; text: string; line: number };
/** `lines`: the page's text lines the table replaces. `rows`: its cells, or one cell per printed row when unreliable. */
export type PageTable = { lines: number[]; rows: string[][]; header: boolean; reliable: boolean };

type Row = { y: number; size: number; pieces: Fragment[] };
type Span = { x0: number; x1: number };

/** Clear space, in font sizes, that separates columns; and the most between two printed rows of one table. */
const GUTTER = 0.7;
const MAX_ROW_GAP = 3.4;
const MIN_ROWS = 3;
const MAX_ROWS = 200;
/** Between the parts of a row that is shown as a line of text. */
const ROW_SEPARATOR = ' · ';
/** A list marker at the start of a row: a symbol, "1." or "a)". */
const MARKER = /^(?:[^\p{L}\p{N}]{1,2}|\d{1,2}[.)]|[a-z][.)])$/iu;
const LISTED = /^(?:[^\p{L}\p{N}\s("'¿¡]{1,2}|\d{1,2}[.)])\s+\S/u;

const wordsOf = (text: string) => text.split(/\s+/).filter(Boolean).length;
const isFigure = (text: string) => /\d/.test(text) && !/\p{L}{4}/u.test(text);

/** Text printed on the same baseline, from left to right; pieces closer than a column gap are one, and so is a list marker with its text. */
function printedRows(fragments: readonly Fragment[]): Row[] {
  const rows: Row[] = [];
  for (const piece of [...fragments].sort((a, b) => b.y - a.y || a.x0 - b.x0)) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row.y - piece.y) <= 0.35 * Math.min(row.size, piece.size)) {
      row.pieces.push(piece);
      row.size = Math.max(row.size, piece.size);
    } else rows.push({ y: piece.y, size: piece.size, pieces: [piece] });
  }
  for (const row of rows) {
    const merged: Fragment[] = [];
    for (const piece of row.pieces.sort((a, b) => a.x0 - b.x0)) {
      const last = merged[merged.length - 1];
      if (last && (piece.x0 - last.x1 < GUTTER * row.size || (merged.length === 1 && MARKER.test(last.text)))) {
        merged[merged.length - 1] = { ...last, x1: Math.max(last.x1, piece.x1), text: `${last.text} ${piece.text}` };
      } else merged.push(piece);
    }
    row.pieces = merged;
  }
  return rows;
}

/** The columns of a group of rows: the stretches of the page they print on, separated by clear space in every row. */
function columnsOf(rows: readonly Row[]): Span[] {
  const spans: Span[] = [];
  const size = Math.max(...rows.map((row) => row.size));
  for (const piece of rows.flatMap((row) => row.pieces).sort((a, b) => a.x0 - b.x0)) {
    const last = spans[spans.length - 1];
    if (last && piece.x0 - last.x1 < GUTTER * size) last.x1 = Math.max(last.x1, piece.x1);
    else spans.push({ x0: piece.x0, x1: piece.x1 });
  }
  return spans;
}

const cellsOf = (row: Row, columns: readonly Span[]) => columns.map((column) => row.pieces.filter((piece) => piece.x0 >= column.x0 - 0.01 && piece.x0 <= column.x1).map((piece) => piece.text).join(' '));

const piecesByColumn = (rows: readonly Row[], columns: readonly Span[]) => columns.map((column) => rows.flatMap((row) => row.pieces.filter((piece) => piece.x0 >= column.x0 - 0.01 && piece.x0 <= column.x1)));
/** Whether every column holds lines of text rather than names and figures. */
const isProse = (byColumn: Fragment[][]) => byColumn.every((pieces) => pieces.reduce((sum, piece) => sum + wordsOf(piece.text), 0) / pieces.length >= 4);

/** Columns of running text (a two-column page): lists side by side, or long lines with one whole column printed before the next. */
function isRunningText(rows: readonly Row[], columns: readonly Span[]): boolean {
  const byColumn = piecesByColumn(rows, columns);
  if (byColumn.filter((pieces) => pieces.filter((piece) => LISTED.test(piece.text)).length * 2 >= pieces.length).length >= 2) return true;
  if (!isProse(byColumn)) return false;
  return byColumn.every((pieces, index) => index === 0 || Math.min(...pieces.map((piece) => piece.line)) > Math.max(...byColumn[index - 1]!.map((piece) => piece.line)));
}

/** The table's rows from its printed rows: wrapped cells joined. Null when the rows cannot be told apart. */
function readRows(rows: readonly Row[], columns: readonly Span[]): string[][] | null {
  const size = Math.max(...rows.map((row) => row.size));
  const gaps = rows.slice(1).map((row, index) => rows[index]!.y - row.y);
  // Cells centred on taller ones print between the lines of the others: a line's normal height is then assumed.
  const tightest = Math.min(...gaps);
  const leading = tightest < 0.9 * size ? 1.2 * size : tightest;
  const spaced = gaps.some((gap) => gap > leading * 1.25);
  if (!spaced && (tightest < 0.9 * size || isProse(piecesByColumn(rows, columns)))) return null;
  const out: string[][] = [];
  rows.forEach((row, index) => {
    const cells = cellsOf(row, columns);
    const previous = out[out.length - 1];
    const filled = cells.filter(Boolean).length;
    // With space between the rows, close lines are one row; without, a line that has no first cell goes on with the last.
    const goesOn = spaced ? index > 0 && gaps[index - 1]! <= leading * 1.25 : !cells[0] || (filled === 1 && /^\p{Ll}/u.test(cells[0]));
    if (previous && goesOn) cells.forEach((cell, column) => (previous[column] = [previous[column], cell].filter(Boolean).join(' ')));
    else out.push(cells);
  });
  const complete = out.filter((cells) => cells.filter(Boolean).length >= 2).length;
  return out.length >= MIN_ROWS - 1 && complete >= out.length * 0.7 && complete >= 2 ? out : null;
}

/** Whether the first row reads as the names of the columns: words above figures, or a few words in every cell. */
export function namesColumns(cells: readonly string[][]): boolean {
  if (cells.length < 2 || cells[0]!.length < 2 || !cells[0]!.every(Boolean) || cells[0]!.slice(1).some(isFigure)) return false;
  return cells.slice(1).some((row) => row.slice(1).some(isFigure)) || cells[0]!.length >= 3 || cells[0]!.every((cell) => wordsOf(cell) <= 4);
}

/** Whether the first row names the columns: printed in another font, or by its words. */
function hasHeader(rows: readonly Row[], cells: readonly string[][]): boolean {
  const [first, ...rest] = rows;
  const other = rest.filter((row) => row.pieces.length > 1);
  if (other.length && first!.pieces.every((piece) => other.every((row) => row.pieces[row.pieces.length - 1]!.font !== piece.font))) return true;
  return namesColumns(cells);
}

/** The tables of one page, in the order they are printed. */
export function findTables(fragments: readonly Fragment[]): PageTable[] {
  const rows = printedRows(fragments);
  const tables: PageTable[] = [];
  for (let start = 0; start < rows.length; ) {
    if (rows[start]!.pieces.length < 2) {
      start += 1;
      continue;
    }
    let end = start + 1;
    let columns = columnsOf([rows[start]!]);
    while (end < rows.length && end - start < MAX_ROWS) {
      const next = rows[end]!;
      if (rows[end - 1]!.y - next.y > MAX_ROW_GAP * Math.max(next.size, rows[end - 1]!.size)) break;
      const wider = columnsOf(rows.slice(start, end + 1));
      if (wider.length < 2 || wider.length < columns.length) break;
      // Text wider than its column, or set in another size, is no longer the table.
      if (next.pieces.length === 1 && Math.abs(next.size - rows[end - 1]!.size) > 0.15 * next.size) break;
      columns = wider;
      end += 1;
    }
    // A short line of text under the table lines up with its first column: it is not a row.
    const isTail = (index: number) => {
      const row = rows[index]!;
      return row.pieces.length === 1 && cellsOf(row, columns)[0] !== '' && rows[index - 1]!.y - row.y > 1.3 * row.size;
    };
    while (end - start > 1 && isTail(end - 1)) end -= 1;
    const own = rows.slice(start, end);
    columns = columnsOf(own);
    const several = own.filter((row) => row.pieces.length >= 2).length;
    const filled = own.reduce((sum, row) => sum + cellsOf(row, columns).filter(Boolean).length, 0);
    if (several < MIN_ROWS || columns.length < 2 || filled < own.length * columns.length * 0.45 || isRunningText(own, columns)) {
      start += 1;
      continue;
    }
    const cells = readRows(own, columns);
    tables.push({
      lines: [...new Set(own.flatMap((row) => row.pieces.map((piece) => piece.line)))].sort((a, b) => a - b),
      rows: cells ?? own.map((row) => [row.pieces.map((piece) => piece.text).join(ROW_SEPARATOR)]),
      header: cells !== null && hasHeader(own, cells),
      reliable: cells !== null,
    });
    start = end;
  }
  return tables;
}
