/**
 * AP-REBUILD-01 C1 headings of real slide decks and handbooks: titles wrapped over several lines, pieces of titles,
 * chapter labels and words that lost a letter. Made-up PDFs only.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractDocument } from '../../src/documents/extract.js';
import { isTitleFragment } from '../../src/study-packs/clean.js';
import { buildStudyPack } from '../../src/study-packs/generator.js';
import { repairLigatures } from '../../src/study-packs/ligatures.js';
import { isLabelOnly } from '../../src/study-packs/structure.js';
import type { StudyPack } from '../../src/study-packs/types.js';
import { makeStructuredPdf, type OutlineEntry, type StyledLine } from '../helpers/study-pack-fixtures.js';

const H1 = (text: string): StyledLine => ({ text, size: 28, bold: true });
const H2 = (text: string): StyledLine => ({ text, size: 20, bold: true });
const BIG = (text: string): StyledLine => ({ text, size: 16 });
const BODY = [
  'A tide gauge is an instrument that records the height of the water at a fixed place during the day.',
  'Keepers compare the readings with the previous night before they change any setting on the station.',
  'Clear routines reduce the chance that a light goes dark during the busiest hours of coastal traffic.',
];

async function packOf(pages: StyledLine[][], outline?: OutlineEntry[]): Promise<StudyPack> {
  const extracted = await extractDocument(makeStructuredPdf(pages, outline ? { outline } : {}), 'pdf');
  assert.ok(extracted.ok);
  return buildStudyPack({ title: 'module-file', segments: extracted.segments, format: 'pdf', structure: extracted.structure ?? null, restoredPages: [], seed: 'headings' }).pack;
}
const titles = (pack: StudyPack) => pack.modules.flatMap((module) => [module.title, ...module.sections.map((section) => section.title)]);
const textOf = (pack: StudyPack) => JSON.stringify(pack.modules.map((module) => module.sections.map((section) => section.cards)));

describe('AP-REBUILD-01 C1: headings wrapped over several lines', () => {
  it('joins them into one title, on chapter pages and on slides', async () => {
    const pack = await packOf([
      [H1('1. Discover the Fundamentals of'), H1('Harbour Lighting')],
      [H2('Is the Automatic Light a Friend or a'), H2('Competitor?'), ...BODY],
      [H2('How Keepers Work Together in'), H2('General'), ...BODY],
      [H1('2. Plan the Work of a Station'), H1('During Winter')],
      [H2('Daily Routine'), ...BODY],
      [H2('Safety First'), ...BODY],
    ]);
    assert.deepEqual(titles(pack), [
      '1. Discover the Fundamentals of Harbour Lighting',
      'Is the Automatic Light a Friend or a Competitor?',
      'How Keepers Work Together in General',
      '2. Plan the Work of a Station During Winter',
      'Daily Routine',
      'Safety First',
    ]);
  });

  it('reads large text that fills several lines as text, never as titles', async () => {
    const pack = await packOf([
      [H2('Why Records Matter'), ...BODY],
      [H2('A Look Back'), BIG("Teaching keepers to read the sea is one of a station's"), BIG('oldest duties, and every new keeper learns it in the'), BIG('first weeks of the season from a senior colleague'), BIG('Learning')],
      [H2('Tools of the Trade'), ...BODY],
    ]);
    assert.deepEqual(titles(pack), ['module-file', 'Why Records Matter', 'A Look Back', 'Tools of the Trade']);
    assert.match(textOf(pack), /Teaching keepers to read the sea is one of a station's oldest duties/);
  });

  it('takes the whole title from the bookmark when the text wraps it', async () => {
    const chapters = [
      { title: 'Lights that Guide Vessels along the Coast', page: 1 },
      { title: 'Records that Every Station Keeps', page: 3 },
    ];
    const pack = await packOf(
      [
        ['Lights that Guide Vessels', 'along the Coast', ...BODY],
        [H2('Range Lights'), ...BODY],
        ['Records that Every Station Keeps', ...BODY],
        [H2('Keeper Log'), ...BODY],
      ],
      chapters,
    );
    assert.deepEqual(pack.modules.map((module) => module.title), chapters.map((chapter) => chapter.title));
    assert.ok(!/along the Coast/.test(textOf(pack)), 'the rest of the title is not left in the text');
  });

  it('knows a piece of a title from a title', () => {
    for (const piece of ['Competitor?', '9. Discover the Fundamentals of', "Teaching students to read is one of education's", 'Las bases de la', 'and the results', 'Tools (part', '9.']) assert.ok(isTitleFragment(piece), piece);
    for (const title of ['General', 'What Machine Learning Is', '¿Por qué?', 'Lo que la IA es', 'Module 3', 'Data analysis (basics)', 'Introducción']) assert.ok(!isTitleFragment(title), title);
  });
});

describe('AP-REBUILD-01 C1: chapter labels', () => {
  it('drops a section that only holds a chapter number or a piece of a heading', async () => {
    const pack = await packOf([
      [H2('Harbour Lighting'), ...BODY],
      [H2('Fog Signals'), '9. Discover the Fundamentals of'],
      [H2('Watch Rota'), '9'],
      [H2('Storm Protocol'), ...BODY],
    ]);
    assert.deepEqual(titles(pack), ['module-file', 'Harbour Lighting', 'Storm Protocol']);
    const para = (text: string, number: number | null = null) => ({ kind: number === null ? ('text' as const) : ('numbered' as const), text, number, source: { segmentIndex: 0, label: 'Page 1', page: 1 } });
    assert.ok(isLabelOnly({ paras: [para('Discover the Fundamentals of', 9)] }));
    assert.ok(!isLabelOnly({ paras: [para('Discover the light.', 9)] }), 'a sentence is content');
    assert.ok(!isLabelOnly({ paras: [para('Check the fuel', 1), para('Clean the lens', 2), para('Light the burner', 3)] }), 'steps are content');
  });

  it('drops the name of a chapter printed above the pages of the chapter', async () => {
    const pack = await packOf([
      [H1('1. Discover the Fundamentals of'), H1('Harbour Lighting')],
      ['1. Discover the Fundamentals of', H2('Range Lights'), ...BODY],
      ['1. Discover the Fundamentals of', H2('Fog Signals'), ...BODY],
      [H1('2. Keep the Records of a Station')],
      [H2('Keeper Log'), ...BODY],
      [H2('Fuel Ledger'), ...BODY],
    ]);
    assert.ok(!/Discover the Fundamentals/.test(textOf(pack)));
    assert.deepEqual(titles(pack).slice(0, 3), ['1. Discover the Fundamentals of Harbour Lighting', 'Range Lights', 'Fog Signals']);
  });
});

describe('AP-REBUILD-01 C1: lost ligatures', () => {
  it('repairs what is certain and nothing else', () => {
    assert.equal(repairLigatures('The Oficer is eficient in trafic control.', 'en'), 'The Officer is efficient in traffic control.');
    assert.equal(repairLigatures('ARTIFCIAL arti cial classi cation, defne, workfow', 'en'), 'ARTIFICIAL artificial classification, define, workflow');
    assert.equal(repairLigatures('La clasifcación artifcial infuye en el fujo', 'es'), 'La clasificación artificial influye en el flujo');
    for (const text of ['The oficina and the oficial papers', 'a fight about the fat of the flight', 'an offer of affordable coffee', 'the first officer files the final figures']) assert.equal(repairLigatures(text, 'en'), text);
    for (const text of ['La oficina oficial es eficiente', 'el tráfico diferente afecta la oferta', 'un efecto suficiente y eficaz', 'fuentes confiables']) assert.equal(repairLigatures(text, 'es'), text);
  });

  it('repairs the document before anything is taken from it', async () => {
    const pack = await packOf([
      [H2('The Trafic Oficer'), 'A trafic oficer is a trained person who keeps the harbour entrance clear during the day.', ...BODY],
      [H2('Fog Signals'), ...BODY],
      [H2('Watch Rota'), ...BODY],
    ]);
    assert.equal(titles(pack)[1], 'The Traffic Officer');
    assert.ok(pack.modules[0]!.keyTerms.some((term) => /^Traffic officer$/i.test(term.term)));
    assert.ok(!/trafic|oficer/i.test(JSON.stringify(pack)));
  });
});
