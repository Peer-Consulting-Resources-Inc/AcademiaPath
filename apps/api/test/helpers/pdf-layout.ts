/**
 * AP-REBUILD-01B made-up PDFs with a real page layout, written by the tests (no files, no third-party content): placed
 * text, columns, ruled tables, running headers, turned pages, a text layer with wrong characters, and "scanned" pages
 * (pictures without text, made by scan_pdf.py from a typed page).
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { readerDirectory, readerPython } from './pdf-reader.js';

export type Placed =
  /**
   * `wordGap`: no space characters, only this gap between the words; `letterGap`: extra space between the letters. Both in
   * type sizes.
   */
  | { text: string; x: number; y: number; size?: number; bold?: boolean; wordGap?: number; letterGap?: number }
  /** A straight line, for ruled tables and frames. */
  | { line: [number, number, number, number] }
  /** A light grey box (left, top, right, bottom), drawn before the text it holds. */
  | { box: [number, number, number, number] }
  /** A dark disc (x and y of its middle, radius) with a hole: a logo. */
  | { ring: [number, number, number] };
export type LayoutPage = { items: Placed[]; width?: number; height?: number; rotate?: 90 | 180 | 270 };

const latin1 = (value: string) => Buffer.from(value, 'latin1');
function pdfString(text: string): string {
  let out = '';
  for (const char of text) {
    const code = char === '•' ? 0x95 : char.charCodeAt(0);
    if (char === '(' || char === ')' || char === '\\') out += `\\${char}`;
    else out += code < 32 || code > 126 ? `\\${(code & 0xff).toString(8).padStart(3, '0')}` : char;
  }
  return `(${out})`;
}

/** The operators that show a text: in one piece, or word by word with a gap and no space characters. */
function showText(text: string, size: number, wordGap?: number, letterGap = 0): string {
  const show = wordGap === undefined ? `${pdfString(text)} Tj` : `[${text.split(' ').map(pdfString).join(` ${-Math.round((wordGap - letterGap) * 1000)} `)}] TJ`;
  return letterGap ? `${letterGap * size} Tc ${show} 0 Tc` : show;
}

/** A disc with a hole of half its size, as Bézier curves. */
function ringPath(x: number, y: number, radius: number): string {
  const circle = (r: number) => {
    const k = 0.5523 * r;
    const curves = [[x + r, y + k, x + k, y + r, x, y + r], [x - k, y + r, x - r, y + k, x - r, y], [x - r, y - k, x - k, y - r, x, y - r], [x + k, y - r, x + r, y - k, x + r, y]];
    return `${x + r} ${y} m ${curves.map((curve) => `${curve.map((value) => value.toFixed(2)).join(' ')} c`).join(' ')} h`;
  };
  return `0.25 g ${circle(radius)} ${circle(radius / 2)} f* 0 g`;
}

/** `y` counts from the top of the page. `garble` maps every character to a wrong one in the text layer (the page looks right). */
export function layoutPdf(pages: LayoutPage[], options: { garble?: boolean } = {}): Buffer {
  const objects: Buffer[] = [];
  const add = (body: Buffer | string) => objects.push(typeof body === 'string' ? latin1(body) : body);
  const catalog = add('');
  const pagesId = add('');
  let toUnicode = '';
  if (options.garble) {
    // Every code points at a character of the private use area, as badly made files do.
    const map = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfrange <21> <FF> <E021> endbfrange endcmap end end`;
    toUnicode = ` /ToUnicode ${add(`<< /Length ${map.length} >>\nstream\n${map}\nendstream`)} 0 R`;
  }
  const regular = add(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding${toUnicode} >>`);
  const bold = add(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding${toUnicode} >>`);
  const ids: number[] = [];
  for (const page of pages) {
    const width = page.width ?? 595;
    const height = page.height ?? 842;
    const ops = page.items
      .map((item) =>
        'line' in item
          ? `0.8 w ${item.line[0]} ${height - item.line[1]} m ${item.line[2]} ${height - item.line[3]} l S`
          : 'box' in item
            ? `0.9 g ${item.box[0]} ${height - item.box[3]} ${item.box[2] - item.box[0]} ${item.box[3] - item.box[1]} re f 0 g`
            : 'ring' in item
              ? ringPath(item.ring[0], height - item.ring[1], item.ring[2])
              : `BT /${item.bold ? 'F2' : 'F1'} ${item.size ?? 11} Tf ${item.x} ${height - item.y} Td ${showText(item.text, item.size ?? 11, item.wordGap, item.letterGap)} ET`,
      )
      .join('\n');
    const body = latin1(ops);
    const content = add(Buffer.concat([latin1(`<< /Length ${body.length} >>\nstream\n`), body, latin1('\nendstream')]));
    ids.push(
      add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${width} ${height}]${page.rotate ? ` /Rotate ${page.rotate}` : ''} /Resources << /Font << /F1 ${regular} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    );
  }
  objects[catalog - 1] = latin1(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  objects[pagesId - 1] = latin1(`<< /Type /Pages /Kids [${ids.map((id) => `${id} 0 R`).join(' ')}] /Count ${ids.length} >>`);
  const chunks = [latin1('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')];
  let offset = chunks[0]!.length;
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(offset);
    const chunk = Buffer.concat([latin1(`${index + 1} 0 obj\n`), body, latin1('\nendobj\n')]);
    chunks.push(chunk);
    offset += chunk.length;
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((value) => `${String(value).padStart(10, '0')} 00000 n \n`).join('')}`;
  chunks.push(latin1(`${xref}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${offset}\n%%EOF\n`));
  return Buffer.concat(chunks);
}

/** Average width of a Helvetica character, enough to wrap made-up paragraphs. */
const WIDTHS: Record<string, number> = { i: 0.222, l: 0.222, j: 0.222, t: 0.278, f: 0.278, r: 0.333, ' ': 0.278, '.': 0.278, ',': 0.278, m: 0.833, w: 0.722, M: 0.833, W: 0.944 };
export const textWidth = (text: string, size: number) => [...text].reduce((sum, char) => sum + (WIDTHS[char] ?? (/[A-Z]/.test(char) ? 0.68 : 0.54)) * size, 0);

export type Flow = { x: number; y: number; width: number; size?: number; leading?: number };
/** A paragraph wrapped into a column; returns its lines and the y under them. */
export function wrap(text: string, flow: Flow, options: { bold?: boolean; first?: string; indent?: number } = {}): { items: Placed[]; y: number } {
  const size = flow.size ?? 11;
  const leading = flow.leading ?? size * 1.25;
  const items: Placed[] = [];
  let y = flow.y;
  let line = '';
  const x = flow.x + (options.indent ?? 0);
  const width = flow.width - (options.indent ?? 0);
  if (options.first) items.push({ text: options.first, x: flow.x, y, size, bold: options.bold });
  const put = () => {
    items.push({ text: line, x, y, size, bold: options.bold });
    y += leading;
    line = '';
  };
  for (const word of text.split(' ')) {
    if (line && textWidth(`${line} ${word}`, size) > width) put();
    line = line ? `${line} ${word}` : word;
  }
  if (line) put();
  return { items, y };
}

/** A page written from top to bottom in one column: headings, paragraphs, lists, a ruled table. */
export type Part =
  | { h1: string }
  | { h2: string }
  | { p: string }
  | { bullets: string[] }
  | { steps: string[] }
  | { table: string[][] };
export function flowPage(parts: Part[], options: { x?: number; y?: number; width?: number; size?: number; header?: string; footer?: string; rotate?: 90 | 180 | 270 } = {}): LayoutPage {
  const flow: Flow = { x: options.x ?? 60, y: options.y ?? 90, width: options.width ?? 475, size: options.size ?? 11 };
  const items: Placed[] = [];
  const write = (text: string, extra: Parameters<typeof wrap>[2] = {}, size = flow.size!) => {
    const out = wrap(text, { ...flow, size }, extra);
    items.push(...out.items);
    flow.y = out.y;
  };
  for (const part of parts) {
    if ('h1' in part) {
      write(part.h1, { bold: true }, 20);
      flow.y += 14;
    } else if ('h2' in part) {
      flow.y += 8;
      write(part.h2, { bold: true }, 14);
      flow.y += 6;
    } else if ('p' in part) {
      write(part.p);
      flow.y += 8;
    } else if ('bullets' in part) {
      for (const item of part.bullets) write(item, { first: '•', indent: 14 });
      flow.y += 8;
    } else if ('steps' in part) {
      part.steps.forEach((item, index) => write(item, { first: `${index + 1}.`, indent: 18 }));
      flow.y += 8;
    } else {
      const columns = part.table[0]!.length;
      const cell = flow.width / columns;
      const row = 24;
      const top = flow.y - 12;
      part.table.forEach((cells, r) => cells.forEach((text, c) => items.push({ text, x: flow.x + c * cell + 6, y: top + r * row + 16, size: 10, bold: r === 0 })));
      for (let r = 0; r <= part.table.length; r += 1) items.push({ line: [flow.x, top + r * row, flow.x + flow.width, top + r * row] });
      for (let c = 0; c <= columns; c += 1) items.push({ line: [flow.x + c * cell, top, flow.x + c * cell, top + part.table.length * row] });
      flow.y = top + part.table.length * row + 24;
    }
  }
  if (options.header) items.push({ text: options.header, x: 60, y: 40, size: 9 });
  if (options.footer) items.push({ text: options.footer, x: 270, y: 810, size: 9 });
  return { items, rotate: options.rotate };
}

/** The pages (or `only` one of them) as pictures, without any text layer. */
export function scanned(pdf: Buffer, options: { turn?: 0 | 90 | 180 | 270; blur?: number; noise?: number; dpi?: number; skew?: number; only?: number } = {}): Buffer {
  const args = Object.entries(options).flatMap(([name, value]) => [`--${name}`, String(value)]);
  const run = spawnSync(readerPython, [join(import.meta.dirname, 'scan_pdf.py'), ...args], { input: pdf, maxBuffer: 64 * 1024 * 1024, env: { PDF_READER_DIR: readerDirectory } });
  if (run.status !== 0) throw new Error(`scan_pdf.py failed: ${run.stderr.toString().slice(-500)}`);
  return run.stdout;
}
