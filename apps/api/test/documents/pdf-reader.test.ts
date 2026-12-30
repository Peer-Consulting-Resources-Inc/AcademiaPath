/**
 * AP-REBUILD-01B: the PDF reader itself (the real Python process, on PDFs made up by the tests), the structure built from
 * its pages, the quality report and the study pack made from them. No database.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkPdfReader, createPdfReader, type RawPage, type ReadPagesResult } from '../../src/documents/pdf-reader.js';
import { qualityOf } from '../../src/documents/pdf-quality.js';
import { rulesStructurer, segmentsOf, type ExtractedDocument } from '../../src/documents/pdf-structure.js';
import { buildStudyPack } from '../../src/study-packs/generator.js';
import { makePdf } from '../helpers/documents.js';
import { flowPage, layoutPdf, scanned, wrap, type LayoutPage, type Placed } from '../helpers/pdf-layout.js';
import { readerConfig as config, readerDirectory, readerPython } from '../helpers/pdf-reader.js';

const read = createPdfReader(config);
const SCRIPT = fileURLToPath(new URL('../../pdf-reader/read_pdf.py', import.meta.url));

const EN = 'A warehouse keeps goods in a known place until somebody needs them. Every shelf has a label, and every label has a number that the stock list repeats. When a parcel arrives, the clerk compares it with the order before it is put away.';
const EN2 = 'The stock list is the written record of what is on each shelf. It changes with every delivery and with every order that leaves the building. A wrong entry costs more time than the count that would have prevented it.';
const ES = 'El almacén guarda la mercancía en un lugar conocido hasta que alguien la necesita. Cada estante tiene una etiqueta, y cada etiqueta tiene un número que se repite en la lista de existencias. Cuando llega un paquete, el encargado lo compara con el pedido.';

async function pagesOf(bytes: Uint8Array): Promise<{ pages: RawPage[]; pageCount: number }> {
  const result = await read(bytes, { first: 1, last: 500, stepMs: 60_000, killMs: 90_000 });
  assert.ok(result.ok, JSON.stringify(result));
  return result;
}
async function documentOf(bytes: Uint8Array): Promise<{ document: ExtractedDocument; raw: RawPage[] }> {
  const { pages, pageCount } = await pagesOf(bytes);
  return { document: rulesStructurer.structure({ pages, pageCount, outline: [] }), raw: pages };
}
const blocksOf = (document: ExtractedDocument) => document.pages.flatMap((page) => page.blocks);
const textsOf = (document: ExtractedDocument, type: string) => blocksOf(document).filter((block) => block.type === type).map((block) => block.text);

/** Two columns of text under a title over the whole width. */
function twoColumns(title: string): LayoutPage {
  const column = (paragraphs: string[], x: number): Placed[] => {
    const items: Placed[] = [];
    let y = 130;
    for (const paragraph of paragraphs) {
      const out = wrap(paragraph, { x, y, width: 225, size: 10 });
      items.push(...out.items);
      y = out.y + 8;
    }
    return items;
  };
  return { items: [{ text: title, x: 60, y: 80, size: 20, bold: true }, ...column([`Left one. ${EN}`, `Left two. ${EN2}`], 60), ...column([`Right one. ${EN2}`, `Right two. ${EN}`], 310)] };
}

const lessonParts = [
  { h1: 'Module 2: Storing goods' },
  { p: EN },
  { h2: 'Shelf labels' },
  { bullets: ['Location code: the letters and numbers that name one shelf and one position on it, also when the shelf is empty.', 'Weight limit: the heaviest load the shelf may carry.'] },
  { p: 'Follow these steps:' },
  { steps: ['Check the label.', 'Lift the parcel with both hands and keep your back straight while you turn to the shelf.', 'Write the position in the stock list.'] },
  { table: [['Zone', 'Goods', 'Temperature'], ['A', 'Dry food', '18 degrees'], ['B', 'Frozen food', '-20 degrees']] },
  { p: 'Example: A clerk receives twelve boxes but the order lists ten, so two boxes wait in the return zone.' },
  { p: 'Note: Never climb a shelf.' },
  { p: 'Figure 3. The path of a parcel' },
];

describe('AP-REBUILD-01B PDF reader (the Python process)', () => {
  it('is complete, and reports the guards it runs under', async () => {
    const check = await checkPdfReader(config);
    assert.ok(check.ok, 'install the reader first: apps/api/pdf-reader/install.sh');
    if (process.platform === 'linux') assert.deepEqual(Object.keys(check.guards).sort(), ['files', 'network']);
    assert.deepEqual(await checkPdfReader({ ...config, directory: '/nowhere' }), { ok: false });
    assert.deepEqual(await checkPdfReader({ ...config, python: '/nowhere/python3' }), { ok: false });
  });

  it('reads two columns one after the other, not line by line across the page', async () => {
    const { document, raw } = await documentOf(layoutPdf([twoColumns('Module 1: Receiving goods')]));
    assert.equal(raw[0]!.columns, 2);
    const starts = blocksOf(document).map((block) => block.text.split('.')[0]);
    assert.deepEqual(starts, ['Module 1: Receiving goods', 'Left one', 'Left two', 'Right one', 'Right two']);
    assert.equal(blocksOf(document)[1]!.text, `Left one. ${EN}`);
  });

  it('tells words apart by their gaps where a file has no space characters, and never splits letters that are set wide apart', async () => {
    const title = 'Storing goods safely';
    const pageWith = (gaps: { wordGap?: number; letterGap?: number }): LayoutPage => {
      const cells = [['Tall shelf', 'Dry food'], ['Cold room', 'Frozen food']].flatMap((row, r) => row.map((text, c): Placed => ({ text, x: 66 + c * 200, y: 316 + r * 24, size: 10 })));
      const text: Placed[] = [{ text: title, x: 60, y: 80, size: 20, bold: true }, ...wrap(EN, { x: 60, y: 120, width: 420 }).items, ...cells];
      const lines: Placed[] = [...[300, 324, 348].map((y): Placed => ({ line: [60, y, 460, y] })), ...[60, 260, 460].map((x): Placed => ({ line: [x, 300, x, 348] }))];
      return { items: [...text.map((item) => ({ ...item, ...gaps })), ...lines] };
    };
    const cases = [{ wordGap: 0.17 }, { wordGap: 0.17, letterGap: 0.03 }, { letterGap: 0.05 }, { letterGap: 0.1 }, { wordGap: 0.35, letterGap: 0.1 }];
    const { pages } = await pagesOf(layoutPdf(cases.map(pageWith)));
    pages.forEach((entry, index) => {
      assert.equal(entry.source, 'text');
      assert.deepEqual(entry.blocks.map((block) => block.rows ?? block.text), [title, EN, [['Tall shelf', 'Dry food'], ['Cold room', 'Frozen food']]], JSON.stringify(cases[index]));
    });
  });

  it('reads a title on a coloured bar as a title, and one inside a box with text as part of the box', async () => {
    const items: Placed[] = [
      { text: 'Module 1: Receiving goods', x: 60, y: 80, size: 20, bold: true },
      ...wrap(EN, { x: 60, y: 115, width: 475 }).items,
      { box: [50, 182, 545, 210] },
      { text: 'Labels of the tall shelves', x: 60, y: 200, size: 14, bold: true },
      ...wrap(EN2, { x: 60, y: 235, width: 475 }).items,
      { box: [50, 302, 545, 352] },
      { text: 'What to check first', x: 60, y: 320, bold: true },
      ...wrap('Compare the label with the order before the driver leaves the gate.', { x: 60, y: 340, width: 475 }).items,
    ];
    const { document } = await documentOf(layoutPdf([{ items }]));
    assert.deepEqual(blocksOf(document).map((block) => [block.type + (block.level ?? ''), block.text.split(' ').slice(0, 3).join(' ')]), [['heading1', 'Module 1: Receiving'], ['paragraph', 'A warehouse keeps'], ['heading2', 'Labels of the'], ['paragraph', 'The stock list'], ['heading3', 'What to check'], ['callout', 'Compare the label']]);
  });

  it('types headings, lists, steps, tables, examples, callouts and captions', async () => {
    const { document } = await documentOf(layoutPdf([flowPage(lessonParts, { header: 'Warehouse handbook', footer: 'Page 7' })]));
    assert.deepEqual(
      blocksOf(document).map((block) => block.type),
      ['heading', 'paragraph', 'heading', 'list_item', 'list_item', 'paragraph', 'list_item', 'list_item', 'list_item', 'table', 'example', 'callout', 'caption'],
    );
    assert.deepEqual(blocksOf(document).filter((block) => block.type === 'heading').map((block) => [block.level, block.text]), [[1, 'Module 2: Storing goods'], [2, 'Shelf labels']]);
    assert.deepEqual(blocksOf(document).filter((block) => block.type === 'list_item').map((block) => [block.ordered, block.number]), [[false, null], [false, null], [true, 1], [true, 2], [true, 3]]);
    assert.deepEqual(blocksOf(document).find((block) => block.type === 'table')!.rows, [['Zone', 'Goods', 'Temperature'], ['A', 'Dry food', '18 degrees'], ['B', 'Frozen food', '-20 degrees']]);
    assert.ok(blocksOf(document).every((block) => block.page === 1));
    // The running header and the page number are listed, not read.
    assert.deepEqual(document.removed.map((entry) => entry.reason).sort(), ['header_footer', 'page_number']);
  });

  it('reads pages stored sideways or upside down', async () => {
    const typed = flowPage(lessonParts);
    const { pages } = await pagesOf(layoutPdf([typed, { ...typed, rotate: 90 }, { ...typed, rotate: 180 }, { ...typed, rotate: 270 }]));
    const texts = pages.map((page) => page.blocks.map((block) => [block.type, block.text, block.rows]));
    for (const turned of texts.slice(1)) assert.deepEqual(turned, texts[0]);
  });

  it('reads scanned pages with OCR, in English and Spanish, also when they were scanned sideways', async () => {
    const english = layoutPdf([flowPage(lessonParts)]);
    const spanish = layoutPdf([flowPage([{ h1: 'Módulo 1: Recepción de mercancía' }, { p: ES }, { h2: 'Etiquetas del almacén' }, { bullets: ['Código de ubicación: las letras y los números que nombran un estante.', 'Límite de peso: la carga que soporta el estante.'] }, { p: ES }])]);
    const [en, es, turned] = await Promise.all([documentOf(scanned(english)), documentOf(scanned(spanish)), documentOf(scanned(english, { turn: 90 }))]);
    for (const { raw } of [en, es, turned]) {
      assert.equal(raw[0]!.source, 'ocr');
      assert.ok(raw[0]!.confidence! >= 85, `confidence ${raw[0]!.confidence}`);
    }
    for (const { document } of [en, turned]) {
      assert.deepEqual(textsOf(document, 'heading'), ['Module 2: Storing goods', 'Shelf labels']);
      assert.ok(textsOf(document, 'paragraph').includes(EN));
      assert.deepEqual(blocksOf(document).find((block) => block.type === 'table')!.rows![2], ['B', 'Frozen food', '-20 degrees']);
      assert.equal(blocksOf(document).filter((block) => block.ordered).length, 3);
    }
    assert.equal(es.document.language, 'es');
    assert.deepEqual(textsOf(es.document, 'heading'), ['Módulo 1: Recepción de mercancía', 'Etiquetas del almacén']);
    assert.match(textsOf(es.document, 'paragraph')[0]!, /El almacén guarda la mercancía en un lugar conocido hasta que alguien la necesita\./);
  });

  it('never takes a title from a page of logos: it is a picture, or its text stays text', async () => {
    const names = ['Tarn', 'ORVEX', 'Q-Lab', 'nemia', 'Ulbo', 'vertu', 'DEKRO', 'Osma', 'SGX'];
    const logos = (title: string): Placed[] => [
      { text: title, x: 60, y: 80, size: 22, bold: true },
      ...names.flatMap((name, index): Placed[] => {
        const [x, y] = [70 + (index % 3) * 165, 150 + Math.floor(index / 3) * 130];
        return [{ ring: [x + 24, y, 24] }, { text: name, x: x + (index % 2 ? 56 : 0), y: y + (index % 2 ? 8 : 50), size: 18 + (index % 3) * 6, bold: index % 2 === 0 }];
      }),
    ];
    const lesson = flowPage([{ h1: 'Module 2: Storing goods' }, { p: EN }, { h2: 'Shelf labels' }, { p: EN2 }]);
    // Logos alone, and logos over a few lines of small print, between two typed pages.
    const { document, raw } = await documentOf(scanned(layoutPdf([lesson, { items: logos('Memberships held by the depot') }, lesson]), { only: 2 }));
    assert.deepEqual(raw.map((entry) => [entry.source, entry.status]), [['text', 'ok'], ['ocr', 'picture'], ['text', 'ok']]);
    assert.deepEqual(document.pages[1]!.blocks, []);
    assert.deepEqual(qualityOf(raw, document).leftOut, [{ page: 2, reason: 'picture', confidence: null }]);
    const print = wrap(EN2, { x: 60, y: 600, width: 475 }).items;
    const mixed = await documentOf(scanned(layoutPdf([lesson, { items: [...logos('Our partners'), ...print] }]), { only: 2 }));
    assert.equal(mixed.raw[1]!.status, 'ok');
    assert.deepEqual(mixed.document.pages[1]!.blocks.filter((block) => block.type === 'heading'), []);
    assert.ok(mixed.document.pages[1]!.blocks.some((block) => block.text === EN2));
    // Short lines next to a large picture are kept, as text.
    const lines = ['Check every label twice', 'Count the boxes', 'Sign the delivery note', 'Close the gate'];
    const slide = await documentOf(scanned(layoutPdf([{ items: [{ text: 'Before the lorry leaves', x: 60, y: 90, size: 26, bold: true }, ...lines.map((text, index): Placed => ({ text: `- ${text}`, x: 60, y: 160 + index * 34, size: 16 })), { ring: [420, 420, 120] }] }])));
    assert.ok(slide.raw[0]!.pictures! > 0.5);
    assert.deepEqual(slide.document.pages[0]!.blocks.map((block) => [block.type, block.text]), [['paragraph', 'Before the lorry leaves'], ...lines.map((text) => ['list_item', text])]);
    // A scanned page with nothing but a title is still one.
    const chapter = await documentOf(scanned(layoutPdf([{ items: [{ text: 'Moving goods between two zones', x: 60, y: 300, size: 24, bold: true }] }, lesson])));
    assert.deepEqual([chapter.raw[0]!.status, chapter.document.pages[0]!.blocks.map((block) => block.type)], ['ok', ['heading']]);
  });

  it('reads the picture of a page whose text layer is garbled, and leaves out scans it cannot trust', async () => {
    const typed = [flowPage(lessonParts)];
    const garbled = await documentOf(layoutPdf(typed, { garble: true }));
    assert.deepEqual([garbled.raw[0]!.source, garbled.raw[0]!.status, garbled.raw[0]!.garbled], ['ocr', 'ok', 1]);
    assert.ok(textsOf(garbled.document, 'paragraph').includes(EN));
    const poor = await documentOf(scanned(layoutPdf(typed), { blur: 2.2, noise: 10, dpi: 100 }));
    assert.equal(poor.raw[0]!.status, 'low_confidence');
    assert.deepEqual(blocksOf(poor.document), []);
    const report = qualityOf(poor.raw, poor.document);
    assert.deepEqual([report.verdict, report.reasons[0], report.leftOut.map((entry) => entry.page)], ['not_usable', 'no_readable_text', [1]]);
  });

  it('tells empty, damaged and protected files apart', async () => {
    const blank = await documentOf(layoutPdf([{ items: [] }, { items: [{ line: [10, 10, 500, 500] }] }]));
    assert.deepEqual(blank.raw.map((page) => page.status), ['blank', 'blank']);
    assert.deepEqual(qualityOf(blank.raw, blank.document).reasons, ['no_readable_text']);
    const options = { first: 1, last: 500, stepMs: 20_000, killMs: 30_000 };
    const refusal = (result: ReadPagesResult) => (result.ok ? 'read' : result.reason);
    assert.equal(refusal(await read(Buffer.from('not a pdf'), options)), 'malformed');
    assert.equal(refusal(await read(layoutPdf([flowPage(lessonParts)]).subarray(0, 1500), options)), 'malformed');
    assert.equal(refusal(await read(makePdf([['Secret text']], { encryptMarker: true }), options)), 'encrypted');
  });

  it('works in steps: a run stops at its time budget and the next one goes on where it stopped', async () => {
    const pages = Array.from({ length: 6 }, (_, index) => flowPage([{ h1: `Module ${index + 1}: Part` }, { p: EN }]));
    const bytes = layoutPdf(pages);
    const seen: number[] = [];
    let steps = 0;
    while (seen.length < pages.length) {
      const result = await read(bytes, { first: seen.length + 1, last: 500, stepMs: 1, killMs: 30_000 });
      assert.ok(result.ok);
      assert.equal(result.pageCount, 6);
      assert.ok(result.pages.length >= 1, 'every step reads at least one page');
      seen.push(...result.pages.map((page) => page.page));
      steps += 1;
    }
    assert.deepEqual(seen, [1, 2, 3, 4, 5, 6]);
    assert.ok(steps > 1);
  });

  it('is stopped when it runs over its time or is no longer wanted', async () => {
    const bytes = scanned(layoutPdf([flowPage(lessonParts), flowPage(lessonParts)]));
    const started = Date.now();
    const slow = await read(bytes, { first: 1, last: 2, stepMs: 60_000, killMs: 1200 });
    assert.ok(Date.now() - started < 10_000, 'stopped at its time');
    // How far it got depends on the computer. A page that had no time is not called unreadable: it is read again.
    if (slow.ok) assert.ok(slow.pages.every((entry) => entry.status === 'ok'));
    else assert.equal(slow.reason, 'timeout');
    const controller = new AbortController();
    const cancelled = read(bytes, { first: 1, last: 2, stepMs: 60_000, killMs: 60_000, signal: controller.signal });
    setTimeout(() => controller.abort(), 200);
    assert.deepEqual(await cancelled, { ok: false, reason: 'aborted' });
  });

  it('leaves a page out only after it had all the time a page may take; after a shorter run it is tried again', async () => {
    // A stand-in for the reader that opens a file of three pages and never finishes the first one it is asked for.
    const directory = await mkdtemp(join(tmpdir(), 'ap-slow-reader-'));
    const python = join(directory, 'reader');
    await writeFile(python, `#!/bin/sh\necho '{"type":"document","version":1,"pageCount":3}'\nexec sleep 60\n`, { mode: 0o755 });
    try {
      const options = { first: 2, last: 3, stepMs: 60_000, killMs: 1500 };
      const short = await createPdfReader({ ...config, python })(Buffer.from('a file'), options);
      assert.deepEqual(short, { ok: true, pageCount: 3, pages: [] });
      const full = await createPdfReader({ ...config, python, killMs: options.killMs })(Buffer.from('a file'), options);
      assert.ok(full.ok);
      assert.deepEqual(full.pages.map((entry) => [entry.page, entry.status, entry.blocks]), [[2, 'timeout', []]]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('has no network, writes nothing and starts nothing but Tesseract', () => {
    // The guards of the real script, tried from inside its process.
    const probe = `
import json, os, sys
sys.path.insert(0, sys.argv[1])
import read_pdf
guards = read_pdf.lock_down(0)
out = {"guards": guards}
def attempt(name, action):
    try:
        action()
        out[name] = "allowed"
    except BaseException as error:
        out[name] = type(error).__name__
import socket, subprocess
attempt("socket", lambda: socket.socket())
attempt("write", lambda: open(sys.argv[2], "w"))
attempt("shell", lambda: subprocess.run(["/bin/sh", "-c", "true"], check=True))
attempt("passwd", lambda: open("/etc/passwd").read())
print(json.dumps(out))
`;
    const run = spawnSync(readerPython, ['-I', '-c', probe, join(SCRIPT, '..'), join(readerDirectory, 'probe.txt')], { env: { PATH: process.env.PATH ?? '', PDF_READER_DIR: readerDirectory }, encoding: 'utf8' });
    const out = JSON.parse(run.stdout) as Record<string, string> & { guards: { files: string } };
    assert.notEqual(out.socket, 'allowed');
    assert.notEqual(out.write, 'allowed');
    assert.notEqual(out.shell, 'allowed');
    if (out.guards.files === 'kernel') assert.notEqual(out.passwd, 'allowed');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Rules on made-up reader output

type Draft = Partial<RawPage['blocks'][number]> & { text?: string };
const page = (number: number, blocks: Draft[], extra: Partial<RawPage> = {}): RawPage => ({
  page: number,
  source: 'text',
  status: 'ok',
  confidence: null,
  garbled: 0,
  columns: 1,
  blocks: blocks.map((block, index) => ({ type: 'paragraph', text: '', size: 11, bold: false, top: 0.2 + index * 0.05, bottom: 0.24 + index * 0.05, ...block })),
  ...extra,
});
const structured = (pages: RawPage[], outline: Array<{ title: string; level: number; page: number }> = []) => rulesStructurer.structure({ pages, pageCount: pages.length, outline });

describe('AP-REBUILD-01B document structure', () => {
  it('takes out running headers, footers and page numbers by their place, also when chapters have their own', () => {
    const pages = Array.from({ length: 12 }, (_, index) =>
      page(index + 1, [
        { text: index < 6 ? 'Receiving goods' : 'Storing goods', size: 9, top: 0.04, bottom: 0.05 },
        { text: EN },
        { text: `${index + 1}`, size: 9, top: 0.95, bottom: 0.96 },
        { text: `Handbook 2026 | ${index + 1}`, size: 9, top: 0.97, bottom: 0.98 },
      ]),
    );
    const document = structured(pages);
    assert.ok(blocksOf(document).every((block) => block.text === EN), JSON.stringify(blocksOf(document).slice(0, 3)));
    assert.deepEqual(document.removed.map((entry) => [entry.reason, entry.sample, entry.count]).sort(), [
      ['header_footer', 'Handbook 2026 | 1', 12],
      ['header_footer', 'Receiving goods', 6],
      ['header_footer', 'Storing goods', 6],
      ['page_number', '1', 12],
    ]);
  });

  it('keeps a title that is printed again on every page once', () => {
    const document = structured([1, 2, 3, 4].map((number) => page(number, [{ text: 'Module 1: Receiving goods', size: 20, bold: true, top: 0.08, bottom: 0.1 }, { text: `${number}. ${EN}` }])));
    assert.equal(textsOf(document, 'heading').length, 1);
    assert.equal(textsOf(document, 'paragraph').length, 4);
  });

  it('joins a paragraph and a table that go on over the page, but never over a page that was left out', () => {
    const header = ['Zone', 'Goods'];
    const cut = (status: RawPage['status']) =>
      structured([
        page(1, [{ text: EN }, { text: 'The clerk writes the position of every parcel in the', top: 0.9, bottom: 0.92 }]),
        ...(status === 'ok' ? [] : [page(2, [], { status, source: 'ocr', confidence: 40 })]),
        page(status === 'ok' ? 2 : 3, [{ text: 'stock list before the next delivery.', top: 0.1, bottom: 0.12 }, { type: 'table', rows: [header, ['A', 'Dry food']], top: 0.8, bottom: 0.94 }]),
        page(status === 'ok' ? 3 : 4, [{ type: 'table', rows: [header, ['B', 'Frozen food']], top: 0.05, bottom: 0.2 }]),
      ]);
    const joined = cut('ok');
    assert.deepEqual(textsOf(joined, 'paragraph'), [EN, 'The clerk writes the position of every parcel in the stock list before the next delivery.']);
    assert.deepEqual(blocksOf(joined).filter((block) => block.type === 'table').map((block) => [block.page, block.rows]), [[2, [header, ['A', 'Dry food'], ['B', 'Frozen food']]]]);
    assert.equal(textsOf(cut('low_confidence'), 'paragraph').length, 3);
  });

  it('flags contents pages and front and back matter, and closes at a reference list in the middle of a page', () => {
    const document = structured([
      page(1, [{ text: 'Warehouse handbook', size: 30, bold: true }]),
      page(2, [{ text: 'Contents', size: 16, bold: true }, { text: 'Receiving goods ........ 3' }, { text: 'Storing goods ........ 5' }, { text: 'Shipping ........ 7' }]),
      page(3, [{ text: 'Module 1: Receiving goods', size: 20, bold: true }, { text: EN }]),
      page(4, [{ text: 'Module 2: Storing goods', size: 20, bold: true }, { text: EN2 }]),
      page(5, [{ text: 'Shelf labels', size: 14, bold: true }, { text: EN }, { text: 'References', size: 14, bold: true, top: 0.6 }, { text: 'Doe, J. (2020). A made-up book about shelves.', top: 0.7 }]),
      page(6, [{ text: 'Index', size: 16, bold: true }, { text: 'label 3, 5' }, { text: 'shelf 3, 4' }]),
    ]);
    assert.deepEqual(document.pages.map((entry) => entry.role), ['front_matter', 'toc', 'content', 'content', 'content', 'back_matter']);
    assert.deepEqual(document.pages[4]!.blocks.map((block) => block.text), ['Shelf labels', EN]);
    // Flagged pages keep their blocks, so staff can put them back.
    assert.equal(document.pages[1]!.blocks.length, 4);
  });

  it('gives scanned pages one text size, and finds titles in plain text by their form', () => {
    const scan = { source: 'ocr' as const, confidence: 92 };
    const document = structured([
      page(1, [{ text: 'Module 1: Receiving goods', size: 19.5 }, { text: EN, size: 10.5 }], scan),
      page(2, [{ text: 'Module 2: Storing goods', size: 21 }, { text: EN2, size: 11.5 }, { text: 'SHELF LABELS', size: 11 }, { text: EN, size: 11 }], scan),
    ]);
    assert.deepEqual(blocksOf(document).filter((block) => block.type === 'heading').map((block) => [block.level, block.text]), [[1, 'Module 1: Receiving goods'], [1, 'Module 2: Storing goods'], [2, 'SHELF LABELS']]);
  });

  it('never makes a title of what the OCR read off logos or pictures, also when the words look sure', () => {
    const scan = { source: 'ocr' as const, confidence: 90 };
    const names = { text: 'Partnerships tarn Orvex NEMI ulboser', size: 22 };
    const lesson = page(1, [{ text: 'Module 1: Receiving goods', size: 20 }, { text: EN }]);
    const titles = (blocks: Draft[], extra: Partial<RawPage> = {}) => blocksOf(structured([lesson, page(2, blocks, { ...scan, ...extra })])).filter((block) => block.type === 'heading' && block.page === 2).map((block) => block.text);
    // Mostly pictures, with or without a few lines of text; more loose names than text; a line that may be no text at all.
    assert.deepEqual(titles([names], { pictures: 0.6 }), []);
    assert.deepEqual(titles([names, { text: EN2.split('. ')[0]! }], { pictures: 0.8 }), []);
    assert.deepEqual(titles([names, { text: 'Q-Lab', size: 16 }, { text: EN }], { pictures: 0.2 }), []);
    assert.deepEqual(titles([names, { text: 'Q-Lab', size: 16 }, { text: 'vertu', size: 30 }, { text: EN }], { pictures: 0 }), []);
    assert.deepEqual(titles([{ ...names, doubtful: true }, { text: EN }]), []);
    // The words stay in the text, and nothing else on the page changes.
    const kept = blocksOf(structured([lesson, page(2, [{ ...names, doubtful: true }, { text: EN }], scan)]));
    assert.deepEqual(kept.filter((block) => block.page === 2).map((block) => [block.type, block.text]), [['paragraph', names.text], ['paragraph', EN]]);
    // Real titles of scanned pages, and a chapter's own label on a page with a large picture, are still titles.
    assert.deepEqual(titles([{ text: 'Shelf labels', size: 16 }, { text: EN }, { text: 'Zones', size: 16 }, { text: EN2 }], { pictures: 0.3 }), ['Shelf labels', 'Zones']);
    assert.deepEqual(titles([{ text: 'Module 2: Storing goods', size: 20 }, { text: EN2 }], { pictures: 0.8 }), ['Module 2: Storing goods']);
  });

  it('keeps an example without text under it as text, and a title in a box inside its section', () => {
    const document = structured([
      page(1, [
        { text: 'Module 1: Receiving goods', size: 20, bold: true },
        { text: EN },
        { type: 'example', text: 'Example: two boxes wait in the return zone', bold: true },
        { text: 'Shelf labels', size: 14, bold: true },
        { text: EN2 },
        { type: 'callout', text: 'What to check first', bold: true, framed: true },
        { type: 'callout', text: 'Compare the label with the order before the driver leaves the gate.', framed: true },
        { type: 'example', text: 'Example: the empty shelf' },
        { text: EN },
        { type: 'example', text: 'Example: A clerk receives twelve boxes but the order lists ten.' },
        { type: 'callout', text: 'Note: Never climb a shelf.' },
      ]),
    ]);
    assert.deepEqual(
      blocksOf(document).map((block) => block.type + (block.level ?? '')),
      ['heading1', 'paragraph', 'example', 'heading2', 'paragraph', 'heading3', 'callout', 'heading3', 'paragraph', 'example', 'callout'],
    );
  });

  it('is deterministic, and its text has one segment per page with content', () => {
    const pages = [page(1, [{ text: 'Module 1: Receiving goods', size: 20 }, { text: EN }]), page(2, [], { status: 'blank', source: 'none' }), page(3, [{ type: 'list_item', ordered: true, number: 1, text: 'Check the label.' }, { type: 'list_item', ordered: false, text: 'A pen' }, { type: 'table', rows: [['Zone', 'Goods'], ['A', 'Dry food']] }])];
    assert.equal(JSON.stringify(structured(pages)), JSON.stringify(structured([...pages].reverse())));
    assert.deepEqual(segmentsOf(structured(pages)).map((segment) => [segment.index, segment.label, segment.text]), [
      [0, 'Page 1', `Module 1: Receiving goods\n${EN}`],
      [1, 'Page 3', '1. Check the label.\n• A pen\nZone | Goods\nA | Dry food'],
    ]);
  });
});

describe('AP-REBUILD-01B quality report', () => {
  const lesson = (number: number, extra: Partial<RawPage> = {}) => page(number, [{ text: `Shelf ${number}`, size: 16, bold: true }, { text: EN }], extra);
  const lost = (number: number, confidence: number) => page(number, [], { status: 'low_confidence', source: 'ocr', confidence });
  const report = (pages: RawPage[]) => qualityOf(pages, structured(pages));

  it('is good when everything was read; pictures and empty pages do not count against a document', () => {
    const quality = report([lesson(1), lesson(2), lesson(3), lesson(4), page(5, [], { status: 'picture', source: 'ocr' }), page(6, [], { status: 'blank', source: 'none' })]);
    assert.equal(quality.verdict, 'good');
    assert.deepEqual(quality.pages, { total: 6, read: 4, blank: 1, readablePercent: 100 });
    assert.deepEqual(quality.leftOut, [{ page: 5, reason: 'picture', confidence: null }]);
    assert.equal(quality.headings, 4);
  });

  it('needs attention when pages were left out, words are doubtful, or no titles were found', () => {
    const some = report([lesson(1), lesson(2), lost(3, 41), lesson(4)]);
    assert.deepEqual([some.verdict, some.reasons, some.pages.readablePercent], ['needs_attention', ['pages_left_out'], 75]);
    assert.deepEqual(some.leftOut, [{ page: 3, reason: 'low_confidence', confidence: 41 }]);
    const doubtful = report([lesson(1, { source: 'ocr', confidence: 70 }), lesson(2, { source: 'ocr', confidence: 66 })]);
    assert.deepEqual([doubtful.verdict, doubtful.reasons, doubtful.ocr], ['needs_attention', ['low_ocr_confidence'], { pages: [1, 2], confidence: 68 }]);
    assert.deepEqual(report([lesson(1, { garbled: 0.08 }), lesson(2)]).reasons, ['garbled_text']);
    assert.deepEqual(report(Array.from({ length: 20 }, (_, index) => page(index + 1, [{ text: EN }]))).reasons, ['no_headings']);
    assert.deepEqual(report([lesson(1), page(2, [], { status: 'picture', source: 'ocr' })]).reasons, ['picture_pages']);
  });

  it('is not usable without readable text, with too little of it, or when most pages were lost', () => {
    assert.deepEqual([report([lost(1, 20)]).verdict, report([lost(1, 20)]).reasons], ['not_usable', ['no_readable_text']]);
    assert.equal(report([page(1, [{ text: 'Shelf labels and nothing else.' }])]).reasons[0], 'too_little_text');
    const most = report([lesson(1), lost(2, 30), lost(3, 30)]);
    assert.deepEqual([most.verdict, most.reasons[0], most.pages.readablePercent], ['not_usable', 'few_readable_pages', 33]);
  });
});

describe('AP-REBUILD-01B study pack from the structured document', () => {
  const pages = [
    page(1, [{ text: 'Handbook cover', size: 30, bold: true }]),
    page(2, [
      { text: 'Module 1: Receiving goods', size: 20, bold: true },
      { text: 'Goods receipt', size: 14, bold: true },
      { text: 'A goods receipt is a signed paper that proves the parcel reached the warehouse in good condition.' },
      { type: 'list_item', ordered: true, number: 1, text: 'Check the label.' },
      { type: 'list_item', ordered: true, number: 2, text: 'Sign the goods receipt.' },
      { type: 'table', rows: [['Zone', 'Goods'], ['A', 'Dry food'], ['B', 'Frozen food']] },
      { type: 'caption', text: 'Figure 1. The receiving desk' },
      { text: 'Visit www.example.com' },
    ]),
    page(3, [{ text: 'Module 2: Storing goods', size: 20, bold: true }, { text: 'Shelf labels', size: 14, bold: true }, { text: EN }]),
  ];
  const packOf = (restoredPages: number[] = []) => {
    const extracted = structured(pages);
    return buildStudyPack({ title: 'Handbook', segments: segmentsOf(extracted), format: 'pdf', structure: null, restoredPages, seed: 'a'.repeat(64), extracted });
  };

  it('uses the blocks as they are: steps, tables and whole paragraphs with their page', () => {
    const { pack } = packOf();
    assert.deepEqual(pack.modules.map((module) => module.title), ['Module 1: Receiving goods', 'Module 2: Storing goods']);
    const blocks = pack.modules[0]!.sections[0]!.cards.flatMap((card) => card.blocks);
    assert.deepEqual(blocks.map((block) => block.kind), ['paragraph', 'steps', 'table']);
    assert.deepEqual(blocks[2], { id: blocks[2]!.id, kind: 'table', header: ['Zone', 'Goods'], rows: [['A', 'Dry food'], ['B', 'Frozen food']], source: { segmentIndex: 1, label: 'Page 2', page: 2 } });
    assert.equal(pack.modules[0]!.keyTerms[0]!.term, 'Goods receipt');
    assert.ok(!JSON.stringify(pack.modules).includes('www.example.com'));
    assert.ok(!JSON.stringify(pack.modules).includes('The receiving desk'));
    assert.deepEqual(pack.removed.map((entry) => [entry.scope, entry.reason, entry.source.page]), [['page', 'front_matter', 1], ['line', 'contact', 2]]);
  });

  it('puts a page back when staff restore it, and builds the same bytes every time', () => {
    const { pack } = packOf([1]);
    assert.ok(!pack.removed.some((entry) => entry.scope === 'page'));
    assert.equal(packOf().sha256, packOf().sha256);
  });
});
