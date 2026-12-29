/**
 * AP-REBUILD-01 C1, after a live student test: headers and footers that repeat with the page number are not content, in
 * the study pack, the summary, the brief or the assistant's quotes; and the tables of a PDF stay tables, or one line per
 * printed row. Made-up PDFs only.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import type { DocumentSegment } from '../../src/db/schema/index.js';
import { buildStudyBrief } from '../../src/documents/brief.js';
import { extractDocument } from '../../src/documents/extract.js';
import { runningLinesOf, withoutRunningLines } from '../../src/documents/running-lines.js';
import { withTables, type StoredPdfReader } from '../../src/documents/stored-tables.js';
import { mockSummaryProvider } from '../../src/documents/summary.js';
import { buildStudyPack, rulesV1Generator } from '../../src/study-packs/generator.js';
import { sectionVisuals } from '../../src/study-packs/visuals.js';
import type { Block, StudyPack } from '../../src/study-packs/types.js';
import { makeStructuredPdf, type StyledLine } from '../helpers/study-pack-fixtures.js';

const H2 = (text: string): StyledLine => ({ text, size: 20, bold: true });
const row = (xs: number[], cells: string[], extra: { bold?: boolean; gap?: number } = {}): StyledLine => ({ cells: cells.flatMap((text, index) => (text ? [{ x: xs[index]!, text }] : [])), ...extra });

async function read(pages: StyledLine[][]) {
  const extracted = await extractDocument(makeStructuredPdf(pages), 'pdf');
  assert.ok(extracted.ok);
  return extracted;
}
async function packOf(pages: StyledLine[][]): Promise<StudyPack> {
  const extracted = await read(pages);
  return buildStudyPack({ title: 'module-file', segments: extracted.segments, format: 'pdf', structure: extracted.structure ?? null, restoredPages: [], seed: 'pages' }).pack;
}
const sectionsOf = (pack: StudyPack) => pack.modules.flatMap((module) => module.sections);
const blocksOf = (pack: StudyPack): Block[] => sectionsOf(pack).flatMap((section) => section.cards.flatMap((card) => card.blocks));
const tablesOf = (pack: StudyPack) => blocksOf(pack).flatMap((block) => (block.kind === 'table' ? [{ header: block.header, rows: block.rows }] : []));
const slides = (texts: string[]): DocumentSegment[] => texts.map((text, index) => ({ index, kind: 'slide', label: `Slide ${index + 1}`, text }));

describe('AP-REBUILD-01 C1: headers and footers that repeat with the page number', () => {
  const RUNNING = 'Introduction to Harbour Lights';
  /** Four pages, as short module files are: the header changes only by its page number; page 3 holds nothing else. */
  const pages: StyledLine[][] = [
    [`${RUNNING} 1`, H2('How a Light Works'), 'A range light is a pair of lights that guide a vessel along a safe channel when seen in line.', 'Keepers compare the two lights with the chart before they answer a call from the harbour office.'],
    [`${RUNNING} 2`, H2('Reading the Tide'), 'A tide gauge is an instrument that records the height of the water at a fixed place during the day.', 'Clear routines reduce the chance that a light goes dark during the busiest hours of coastal traffic.'],
    [`${RUNNING} 3`],
    [`${RUNNING} 4`, H2('Keeping the Log'), 'A keeper log is the daily written record of weather, visibility, fuel use and every maintenance task.', 'The log is signed at the end of every watch and kept in the tower for at least seven years.'],
  ];

  it('are in no title, key point, term, question or text of the study pack, and leave no empty section', async () => {
    const pack = await packOf(pages);
    assert.deepEqual(sectionsOf(pack).map((section) => section.title), ['How a Light Works', 'Reading the Tide', 'Keeping the Log']);
    assert.ok(sectionsOf(pack).every((section) => section.cards.length > 0));
    assert.doesNotMatch(JSON.stringify(pack.modules), /Introduction to Harbour/);
    assert.ok(pack.modules[0]!.keyTerms.some((term) => term.term === 'Range light'));
    assert.deepEqual(pack.removed.filter((entry) => entry.reason === 'header_footer').map((entry) => [entry.sample, entry.count]), [[`${RUNNING} 1`, 4]]);
  });

  it('are in no summary, brief or passage the assistant reads', async () => {
    const { segments } = await read(pages);
    assert.ok(segments.every((segment) => segment.text.startsWith(RUNNING)), 'the stored text keeps what the file says');
    const running = runningLinesOf(segments);
    assert.deepEqual(segments.map((segment) => withoutRunningLines(segment, running).split('\n')[0]), ['How a Light Works', 'Reading the Tide', '', 'Keeping the Log']);
    const summary = await mockSummaryProvider.summarize({ segments, revision: 1 });
    assert.ok(summary.points.length > 0);
    const brief = buildStudyBrief({ title: 'Harbour lights', fileName: 'harbour.pdf', format: 'pdf', extractionStatus: 'extracted', extractionDetail: null, truncated: false, segments });
    assert.equal(brief.cleanup.repeatedLinesRemoved, 4);
    for (const value of [summary.points, brief.outline, brief.overview, brief.excerpts, brief.concepts]) assert.doesNotMatch(JSON.stringify(value), /Introduction to Harbour/);
  });

  it('are found at the foot of the page, in Spanish, around the number, and wherever the text shows them', () => {
    const body = (index: number) => [`Lectura ${'abcd'[index]} sobre las luces del puerto.`, `El farero compara las lecturas ${'abcd'[index]} de la noche.`, `Las rutinas claras ${'abcd'[index]} evitan los fallos.`, `Nota final ${'wxyz'[index]} del farero.`];
    const cases = [
      (n: number) => [...body(n - 1), `Curso de Luces de Puerto | Página ${n} de 4`],
      (n: number) => [`${n} · Curso de Luces de Puerto`, ...body(n - 1)],
      (n: number) => [...body(n - 1).slice(0, 2), `Curso de Luces de Puerto ${n + 10}`, ...body(n - 1).slice(2)],
    ];
    for (const lines of cases) {
      const text = slides([1, 2, 3, 4].map((n) => lines(n).join('\n')));
      const running = runningLinesOf(text);
      assert.deepEqual(text.map((page) => withoutRunningLines(page, running).split('\n')), [0, 1, 2, 3].map(body));
    }
  });

  it('are not the numbered parts of a document, nor lines that repeat with another number, nor its whole text', () => {
    const kept = [
      ['Module 1', 'Module 2', 'Module 3', 'Module 4'],
      ['Beacon schedules, part 1', 'Beacon schedules, part 2', 'Beacon schedules, part 3', 'Beacon schedules, part 4'],
      ['Ejercicio práctico n.º 1', 'Ejercicio práctico n.º 2', 'Ejercicio práctico n.º 3', 'Ejercicio práctico n.º 4'],
      ['Fuel used in litres: 31', 'Fuel used in litres: 28', 'Fuel used in litres: 44', 'Fuel used in litres: 12'],
    ];
    for (const titles of kept) {
      // Not at the edge of the page, where an unchanged line is a header by the older rule.
      const text = slides(titles.map((title, index) => ['One', 'Two', title, ...['w', 'x', 'y'].map((letter) => `Line ${letter}${'abcd'[index]} of the page`)].map((line, at) => (at < 2 ? `${line} ${'abcd'[index]}` : line)).join('\n')));
      const running = runningLinesOf(text);
      assert.deepEqual(text.map((page) => withoutRunningLines(page, running)), text.map((page) => page.text), titles[0]);
    }
    const numbered = slides(Array.from({ length: 10 }, (_, n) => `Topic ${n + 1}\nShort bullet ${n + 1}\nAnother item ${n + 1}`));
    assert.equal(runningLinesOf(numbered).size, 0);
  });
});

describe('AP-REBUILD-01 C1: tables of a PDF', () => {
  const X = [72, 220, 420];
  const INTRO = 'The station keeps three lamp types and records how long each one burns before it needs care.';
  const AFTER = 'The arc lamp is the brightest of the three and needs the most care during a long winter night.';

  it('keep their rows and columns, between the paragraphs around them', async () => {
    const pack = await packOf([[H2('Lamp Types'), INTRO, row(X, ['Lamp', 'Fuel', 'Hours'], { bold: true }), row(X, ['Oil lamp', 'Whale oil', '12']), row(X, ['Gas lamp', 'Coal gas', '20']), row(X, ['Arc lamp', 'Electricity', '35']), { text: AFTER, gap: 12 }]]);
    assert.deepEqual(tablesOf(pack), [{ header: ['Lamp', 'Fuel', 'Hours'], rows: [['Oil lamp', 'Whale oil', '12'], ['Gas lamp', 'Coal gas', '20'], ['Arc lamp', 'Electricity', '35']] }]);
    assert.deepEqual(blocksOf(pack).map((block) => (block.kind === 'paragraph' ? block.text : block.kind)), [INTRO, 'table', AFTER]);
    // Its rows are the section's comparison cards, and never a key point.
    const [visual] = sectionVisuals(blocksOf(pack), 'Lamp Types');
    assert.ok(visual?.kind === 'comparison');
    assert.deepEqual(visual.items[0], { title: 'Oil lamp', text: null, facts: [{ label: 'Fuel', value: 'Whale oil' }, { label: 'Hours', value: '12' }] });
    assert.doesNotMatch(JSON.stringify(pack.modules.map((module) => [module.keyPoints, module.sections.map((section) => section.keyPoints)])), /Oil lamp/);
  });

  it('join the lines of a wrapped cell, with or without space between the rows, and centred ones', async () => {
    const wanted = [{ header: ['Lamp', 'What it burns', 'Care'], rows: [['Oil lamp', 'Whale oil, later mineral oil', 'Trim the wick every evening'], ['Gas lamp', 'Coal gas from the harbour works', 'Check the valve'], ['Arc lamp', 'Electricity', 'Replace the rods']] }];
    const lines = (gap: number) => [
      row(X, ['Lamp', 'What it burns', 'Care'], { bold: true }),
      row(X, ['Oil lamp', 'Whale oil, later', 'Trim the wick'], { gap }),
      row(X, ['', 'mineral oil', 'every evening']),
      row(X, ['Gas lamp', 'Coal gas from', 'Check the valve'], { gap }),
      row(X, ['', 'the harbour works', '']),
      row(X, ['Arc lamp', 'Electricity', 'Replace the rods'], { gap }),
    ];
    for (const gap of [0, 8]) assert.deepEqual(tablesOf(await packOf([[H2('Lamp Care'), INTRO, ...lines(gap)]])), wanted);
    const centred = [
      row(X, ['Lamp', 'What it burns', 'Care'], { bold: true }),
      row(X, ['', 'Whale oil, later', ''], { gap: 10 }), row(X, ['Oil lamp', '', 'Trim the wick'], { gap: -8 }), row(X, ['', 'mineral oil', ''], { gap: -8 }),
      row(X, ['', 'Coal gas from', ''], { gap: 10 }), row(X, ['Gas lamp', '', 'Check the valve'], { gap: -8 }), row(X, ['', 'the harbour works', ''], { gap: -8 }),
    ];
    assert.deepEqual(tablesOf(await packOf([[H2('Lamp Care'), INTRO, ...centred]])), [{ header: ['Lamp', 'What it burns', 'Care'], rows: [['Oil lamp', 'Whale oil, later mineral oil', 'Trim the wick'], ['Gas lamp', 'Coal gas from the harbour works', 'Check the valve']] }]);
  });

  it('that cannot be read reliably show one printed row per line, never a run-on paragraph', async () => {
    const unclear = [
      row(X, ['Lamp', 'What it burns', 'Care'], { bold: true }),
      row(X, ['', 'Whale oil, later', '']), row(X, ['Oil lamp', '', 'Trim the wick'], { gap: -8 }), row(X, ['', 'mineral oil', ''], { gap: -8 }),
      row(X, ['', 'Coal gas from', '']), row(X, ['Gas lamp', '', 'Check the valve'], { gap: -8 }), row(X, ['', 'the harbour works', ''], { gap: -8 }),
    ];
    const pack = await packOf([[H2('Lamp Care'), INTRO, ...unclear, { text: AFTER, gap: 14 }]]);
    assert.deepEqual(tablesOf(pack), [{ header: [], rows: [['Lamp · What it burns · Care'], ['Whale oil, later'], ['Oil lamp · Trim the wick'], ['mineral oil'], ['Coal gas from'], ['Gas lamp · Check the valve'], ['the harbour works']] }]);
    assert.deepEqual(sectionVisuals(blocksOf(pack), 'Lamp Care'), []);
    assert.deepEqual(blocksOf(pack).flatMap((block) => (block.kind === 'paragraph' ? [block.text] : [])), [INTRO, AFTER]);
  });

  it('that go on over the page are one table, without the repeated column names or the page header', async () => {
    const running = (n: number) => row([72, 700], ['Harbour Lights Handbook', String(n)]);
    const names = row(X, ['Lamp', 'Fuel', 'Hours'], { bold: true });
    const pack = await packOf([
      [running(1), H2('Lamp Types'), INTRO, names, row(X, ['Oil lamp', 'Whale oil', '12']), row(X, ['Gas lamp', 'Coal gas', '20'])],
      [running(2), names, row(X, ['Arc lamp', 'Electricity', '35']), row(X, ['Spare lamp', 'Mineral oil', '9']), { text: AFTER, gap: 14 }],
      [running(3), H2('The Watch'), 'Keepers compare the readings with the previous night before they change any setting on the station.'],
    ]);
    assert.deepEqual(tablesOf(pack), [{ header: ['Lamp', 'Fuel', 'Hours'], rows: [['Oil lamp', 'Whale oil', '12'], ['Gas lamp', 'Coal gas', '20'], ['Arc lamp', 'Electricity', '35'], ['Spare lamp', 'Mineral oil', '9']] }]);
    assert.doesNotMatch(JSON.stringify(pack.modules), /Harbour Lights Handbook/);
  });

  it('are not lists, a page in two columns, or the table of contents', async () => {
    const bullet = '\u0095';
    const list = await packOf([[H2('Daily Routine'), INTRO, row([72, 100], [bullet, 'Wipe every prism before dusk.']), row([72, 100], [bullet, 'Check the level of the fuel.']), row([72, 100], [bullet, 'Sign the log of the station.'])]]);
    assert.deepEqual(blocksOf(list).map((block) => block.kind), ['paragraph', 'bullets']);
    // Two columns, printed one after the other as writers do.
    const left = ['The keeper climbs the tower before', 'dusk and wipes every prism of the', 'lens with a clean and dry cloth.'];
    const right = ['The harbour office calls at eight', 'and asks for the readings of the', 'gauge at the foot of the tower.'];
    const columns = await packOf([[H2('An Evening'), ...left.map((text) => row([72], [text])), ...right.map((text, index) => ({ cells: [{ x: 420, text }], gap: index ? 0 : -16 * left.length }))]]);
    assert.deepEqual(tablesOf(columns), []);
    assert.match(JSON.stringify(blocksOf(columns)), /The keeper climbs the tower before dusk and wipes every prism of the lens with a clean and dry cloth\./);
    const chapters = Array.from({ length: 6 }, (_, index) => H2(`Station Routine ${'ABCDEF'[index]}`));
    const contents = await packOf([['Contents', ...chapters.map((_, index) => row([72, 500], [`Station Routine ${'ABCDEF'[index]}`, String(index + 2)]))], ...chapters.map((title) => [title, INTRO, AFTER])]);
    assert.deepEqual(tablesOf(contents), []);
    assert.ok(contents.removed.some((entry) => entry.reason === 'toc'));
  });

  it('come from the stored file when a PDF was uploaded before tables were read, only while its text is the same', async () => {
    const bytes = makeStructuredPdf([[H2('Lamp Types'), INTRO, row(X, ['Lamp', 'Fuel', 'Hours'], { bold: true }), row(X, ['Oil lamp', 'Whale oil', '12']), row(X, ['Gas lamp', 'Coal gas', '20'])]]);
    const extracted = await extractDocument(bytes, 'pdf');
    assert.ok(extracted.ok && extracted.structure);
    const { tables, ...older } = extracted.structure;
    assert.equal(tables?.length, 1);
    const document = { id: 'd', activityId: 'a', storageKey: 'k', format: 'pdf', byteSize: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), segments: extracted.segments, structure: older } as unknown as Parameters<typeof withTables>[0];
    const warnings: unknown[] = [];
    const log = { warn: (entry: unknown) => warnings.push(entry), error: () => {} } as unknown as Parameters<typeof withTables>[3];
    let reads = 0;
    const reader = (over: Partial<StoredPdfReader> = {}): StoredPdfReader => ({
      storage: { read: async () => ((reads += 1), bytes) } as unknown as StoredPdfReader['storage'],
      extract: async (data, format) => extractDocument(data, format),
      ...over,
    });
    assert.deepEqual((await withTables(document, reader(), 5000, log)).structure?.tables, tables);
    assert.deepEqual([reads, warnings.length], [1, 0]);
    // Nothing to do: tables already read, not a PDF, or no time left.
    const current = { ...document, structure: extracted.structure };
    const slideDeck = { ...document, format: 'pptx' as const };
    assert.equal(await withTables(current, reader(), 5000, log), current);
    assert.equal(await withTables(slideDeck, reader(), 5000, log), slideDeck);
    assert.equal(await withTables(document, reader(), 500, log), document);
    assert.equal(reads, 1);
    // A file that reads differently now, or cannot be read, is built as it was stored.
    const other = { ...document, segments: [{ ...document.segments[0]!, text: 'Another text' }] };
    assert.equal(await withTables(other, reader(), 5000, log), other);
    const missing = { read: async () => Promise.reject(Object.assign(new Error('gone'), { code: 'ENOENT' })) } as unknown as StoredPdfReader['storage'];
    assert.equal(await withTables(document, reader({ storage: missing }), 5000, log), document);
    assert.equal(warnings.length, 2);
  });
});

it('records the rules version, so packs built before can be rebuilt', () => {
  assert.equal(rulesV1Generator.version, '1.6.0');
});
