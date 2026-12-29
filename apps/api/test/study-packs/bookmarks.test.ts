/**
 * AP-REBUILD-01 C1: PDFs exported from slides carry a bookmark per slide ("Número de diapositiva 77", "Slide 12"). Those
 * bookmarks name nothing, so they never become modules or sections; the real ones, or else the headings of the text, do.
 * And one document that still yields many tiny modules is merged. Every PDF here is made up in the test.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractDocument } from '../../src/documents/extract.js';
import { buildStudyPack, rulesV1Generator } from '../../src/study-packs/generator.js';
import { isGenericBookmark, realOutline } from '../../src/study-packs/structure.js';
import { studentPack } from '../../src/study-packs/student-pack.js';
import { studentOutline } from '../../src/study-packs/views.js';
import { makeStructuredPdf, type OutlineEntry, type StyledLine } from '../helpers/study-pack-fixtures.js';

const TOPICS = ['Beacon schedules', 'Lamp room care', 'Keeper logs', 'Fog signals'];
const SENTENCES = [
  'Keepers compare the readings with the previous night before they change any setting on the station.',
  'Every change to the routine is written down so that the next keeper can continue without guessing.',
  'Small problems are fixed the same day whenever the weather allows a safe climb to the top of the tower.',
  'Clear routines reduce the chance that a light goes dark during the busiest hours of coastal traffic.',
  'Spare parts are stored in dry boxes on the lowest floor so that they stay clean and easy to find.',
];
/** `perTopic` slides for each topic: the first one titled as a chapter, the others as its slides. */
function slides(perTopic: number, chapters = true): StyledLine[][] {
  return TOPICS.flatMap((topic, position) =>
    Array.from({ length: perTopic }, (_, index): StyledLine[] => [
      ...(index === 0 && chapters ? [{ text: `Module ${position + 1}: ${topic}`, size: 26, bold: true }] : []),
      { text: `${topic}, part ${index + 1}`, size: 18, bold: true },
      `The ${topic.toLowerCase()} plan number ${index + 1} is the written agreement that keepers follow during shift ${index + 1}.`,
      ...SENTENCES,
    ]),
  );
}
const bookmarks = (count: number, name: (page: number) => string): OutlineEntry[] => Array.from({ length: count }, (_, index) => ({ title: name(index + 1), page: index + 1 }));
async function packOf(pages: StyledLine[][], outline: OutlineEntry[], title = 'Slides export') {
  const extraction = await extractDocument(new Uint8Array(makeStructuredPdf(pages, { outline })), 'pdf');
  assert.ok('segments' in extraction);
  return buildStudyPack({ title, format: 'pdf', segments: extraction.segments, structure: extraction.structure ?? null, restoredPages: [], seed: 'bookmark-tests' }).pack;
}
const titles = (pack: Awaited<ReturnType<typeof packOf>>) => pack.modules.map((module) => module.title);
const everyTitle = (pack: Awaited<ReturnType<typeof packOf>>) => pack.modules.flatMap((module) => [module.title, ...module.sections.map((section) => section.title ?? '')]);

describe('AP-REBUILD-01 C1: generic slide and page bookmarks', () => {
  it('tells generic bookmarks from real titles in Spanish and English', () => {
    for (const title of ['Número de diapositiva 77', 'Numero de diapositiva 1', 'Diapositiva 3', 'diapositiva 12', 'Slide 12', 'Slide Number 4', 'Page 5', 'Página 9', 'pág. 3', '12', 'Page 5 of 80', 'Diapositiva 4:', 'Untitled Slide', 'Sin título', 'Slide']) {
      assert.equal(isGenericBookmark(title), true, title);
    }
    for (const title of ['Module 1: Foundations', '2. Prepare your data', 'Slide design basics', 'Página web responsiva', '5G networks', 'Page layout 3 rules', 'Diapositivas efectivas', '1 Introducción']) {
      assert.equal(isGenericBookmark(title), false, title);
    }
  });

  it('takes "Slide 12:" off a bookmark that also has a title, and keeps a repeated title once', () => {
    const outline = [
      { title: 'Slide 1: Beacon schedules', level: 1, page: 1 },
      { title: 'Slide 2: Beacon schedules', level: 1, page: 2 },
      { title: 'Diapositiva 3 - Lamp room care', level: 1, page: 3 },
      { title: 'Slide 4', level: 1, page: 4 },
      { title: 'Slide 5: Keeper logs', level: 1, page: 5 },
    ];
    assert.deepEqual(realOutline({ version: 1, outline, lineHints: [], headings: [], slideTitles: [] }).map((entry) => [entry.title, entry.page]), [
      ['Beacon schedules', 1],
      ['Lamp room care', 3],
      ['Keeper logs', 5],
    ]);
  });

  for (const [language, name] of [['Spanish', (page: number) => `Número de diapositiva ${page}`], ['English', (page: number) => `Slide ${page}`]] as const) {
    it(`uses the headings of the text when every bookmark only numbers a slide (${language})`, async () => {
      const pages = slides(6);
      const pack = await packOf(pages, bookmarks(pages.length, name));
      assert.equal(pack.structureSource, 'headings');
      assert.deepEqual(titles(pack), TOPICS.map((topic, index) => `Module ${index + 1}: ${topic}`));
      assert.ok(everyTitle(pack).every((title) => !isGenericBookmark(title)), everyTitle(pack).join(' | '));
      assert.equal(pack.modules[0]!.sections[0]!.title, 'Beacon schedules, part 1');
    });
  }

  it('keeps the real chapters of an outline mixed with slide numbers', async () => {
    const pages = slides(6);
    const outline = bookmarks(pages.length, (page) => ((page - 1) % 6 === 0 ? `Module ${(page - 1) / 6 + 1}: ${TOPICS[(page - 1) / 6]}` : `Diapositiva ${page}`));
    const pack = await packOf(pages, outline);
    assert.equal(pack.structureSource, 'outline');
    assert.deepEqual(titles(pack), TOPICS.map((topic, index) => `Module ${index + 1}: ${topic}`));
    assert.ok(everyTitle(pack).every((title) => !isGenericBookmark(title)));
  });

  it('falls back to the headings when only a few real bookmarks remain', async () => {
    const pages = slides(6);
    const outline = bookmarks(pages.length, (page) => (page === 1 ? 'Welcome slide' : page === 24 ? 'Closing words' : `Page ${page}`));
    const pack = await packOf(pages, outline);
    assert.equal(pack.structureSource, 'headings');
    assert.equal(pack.modules.length, 4);
  });

  it('merges a short document that yields one tiny module per slide into one, with the document title for students', async () => {
    const pages = Array.from({ length: 10 }, (_, index): StyledLine[] => [
      { text: `Chapter ${index + 1}: ${TOPICS[index % 4]} ${index + 1}`, size: 26, bold: true },
      `The ${TOPICS[index % 4]!.toLowerCase()} plan number ${index + 1} is the written agreement that keepers follow during shift ${index + 1}.`,
      ...SENTENCES.slice(0, 2),
    ]);
    const outline = bookmarks(10, (page) => `Chapter ${page}: ${TOPICS[(page - 1) % 4]} ${page}`);
    const pack = await packOf(pages, outline, 'export_final_v2');
    assert.equal(pack.modules.length, 1);
    assert.equal(pack.structureSource, 'single');
    assert.equal(pack.modules[0]!.sections.length, 10, 'each slide title stays as a section');
    assert.equal(pack.modules[0]!.sections[1]!.title, 'Chapter 2: Lamp room care 2');
    assert.equal(studentOutline(studentPack(pack, 'Station routines')).modules[0]!.title, 'Station routines');
  });

  it('merges a long document of tiny modules into a few of a readable size, keeping all the text', async () => {
    const pages = Array.from({ length: 60 }, (_, index): StyledLine[] => [
      { text: `Chapter ${index + 1}: ${TOPICS[index % 4]} ${index + 1}`, size: 26, bold: true },
      `The ${TOPICS[index % 4]!.toLowerCase()} plan number ${index + 1} is the written agreement that keepers follow during shift ${index + 1}.`,
      ...SENTENCES,
    ]);
    const pack = await packOf(pages, bookmarks(60, (page) => `Chapter ${page}: ${TOPICS[(page - 1) % 4]} ${page}`));
    assert.ok(pack.modules.length >= 2 && pack.modules.length <= 6, String(pack.modules.length));
    const text = JSON.stringify(pack.modules.flatMap((module) => module.sections.map((section) => section.cards)));
    for (let index = 1; index <= 60; index += 1) assert.ok(text.includes(`plan number ${index} is`), `page ${index}`);
  });

  it('records rules version 1.6.0, so packs built before can be rebuilt', () => {
    assert.equal(rulesV1Generator.version, '1.6.0');
  });
});
