/**
 * AP-STUDY-01 rules-v1 study pack pipeline, one rule at a time, without a database: cleaning (B), structure (C),
 * blocks, key terms (D) and structure capture at extraction (A). Synthetic text only.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DocumentSegment, DocumentStructure } from '../../src/db/schema/index.js';
import { extractDocument } from '../../src/documents/extract.js';
import { classifyHeadings, cleanDocument, lineNoise, linesOf } from '../../src/study-packs/clean.js';
import { buildBlocks, definitionOf, extractTerms, readingCards, sentenceRecords } from '../../src/study-packs/content.js';
import { outlineChapters, structureDocument, type Para } from '../../src/study-packs/structure.js';
import { cleanInline, sentences } from '../../src/study-packs/text.js';
import type { StudyPackInput } from '../../src/study-packs/types.js';
import { docxEntries, makeZip } from '../helpers/documents.js';
import { makeStructuredPdf } from '../helpers/study-pack-fixtures.js';

const BODY = [
  'Keepers compare the readings with the previous night before they change any setting.',
  'Every change to the routine is written down so that the next keeper can continue the work.',
  'The district office reviews these records every quarter and shares the lessons with all stations.',
];

const pages = (texts: string[][]): DocumentSegment[] => texts.map((lines, index) => ({ index, kind: 'page', label: `Page ${index + 1}`, text: lines.join('\n') }));
const input = (segments: DocumentSegment[], extra: Partial<StudyPackInput> = {}): StudyPackInput => ({
  title: 'Course notes',
  segments,
  format: 'pdf',
  structure: null,
  restoredPages: [],
  seed: 'seed',
  ...extra,
});
function clean(value: StudyPackInput) {
  const lines = linesOf(value.segments, value.structure);
  classifyHeadings(lines, value.format, value.structure);
  return cleanDocument(value, lines, outlineChapters(value.structure).map((entry) => entry.page));
}
const structured = (value: StudyPackInput) => structureDocument(clean(value), value.structure, value.title);
const keptText = (value: StudyPackInput) => clean(value).lines.map((line) => line.text);

describe('step B: cleaning', () => {
  it('drops running headers and footers repeated at the top or bottom of at least 30% of pages, and bare page numbers', () => {
    const segments = pages(Array.from({ length: 10 }, (_, index) => ['Lighthouse Course Handbook', ...BODY, 'Internal training copy', String(index + 1)]));
    const result = clean(input(segments));
    const kept = result.lines.map((line) => line.text);
    assert.ok(!kept.includes('Lighthouse Course Handbook'));
    assert.ok(!kept.includes('Internal training copy'));
    assert.ok(!kept.some((line) => /^\d+$/.test(line)));
    // The same body sentence on every page is kept: only top and bottom lines count as headers and footers.
    assert.equal(kept.filter((line) => line === BODY[1]).length, 10);
    const header = result.removed.find((entry) => entry.sample === 'Lighthouse Course Handbook');
    assert.deepEqual([header?.scope, header?.reason, header?.count], ['line', 'header_footer', 10]);
    assert.equal(result.removed.find((entry) => entry.reason === 'page_number')?.count, 10);
    assert.equal(result.linesRemoved, 30);
  });

  it('keeps a line that repeats on fewer than 30% of pages', () => {
    const segments = pages(Array.from({ length: 10 }, (_, index) => [index < 2 ? 'Appendix note' : `Topic ${index}`, ...BODY]));
    assert.equal(keptText(input(segments)).filter((line) => line === 'Appendix note').length, 2);
  });

  it('recognises page-number forms', () => {
    const segments = pages(Array.from({ length: 6 }, (_, index) => [...BODY, ['Page 3 of 10', 'iv', '- 7 -', 'Página 2', '12', 'p. 4'][index]!]));
    assert.deepEqual(keptText(input(segments)).filter((line) => !BODY.includes(line)), []);
  });

  it('drops table-of-contents pages (dot leaders) and records them as restorable pages', () => {
    const segments = pages([
      ['Chapter 1 Basics', ...BODY],
      ['Contents', 'Basics ........ 1', 'Lamps ........ 4', 'Lenses ........ 9', 'Storms ........ 12'],
      ['Chapter 2 Lamps', ...BODY],
    ]);
    const result = clean(input(segments));
    assert.ok(!result.lines.some((line) => line.segment.index === 1));
    assert.deepEqual(
      result.removed.filter((entry) => entry.scope === 'page').map((entry) => [entry.reason, entry.source.page]),
      [['toc', 2]],
    );
    // Restored by staff: the page is kept.
    const restored = clean(input(segments, { restoredPages: [2] }));
    assert.ok(restored.lines.some((line) => line.text === 'Lamps ........ 4'));
    assert.equal(restored.pagesRemoved, 0);
  });

  it('drops front matter before the first chapter heading and back matter after the main text', () => {
    const segments = pages([
      ['Lighthouse Training', 'Second edition'],
      ['Copyright 2026 Example Press. All rights reserved.', 'ISBN 978-0-00-000000-0', 'Printed for training.'],
      ['Who is this course for?', 'This course was written for new keepers and their supervisors.'],
      ['Chapter 1 Basics', ...BODY],
      ['Chapter 2 Lamps', ...BODY],
      ['Chapter 3 Lenses', ...BODY],
      ['Chapter 4 Storms', ...BODY],
      ['References', 'Example Press (2025). Station procedures.'],
      ['Index', 'Lamp, 4, 9', 'Lens, 12'],
    ]);
    const result = clean(input(segments));
    const pageReasons = result.removed.filter((entry) => entry.scope === 'page').map((entry) => [entry.source.page, entry.reason]);
    assert.deepEqual(pageReasons, [
      [1, 'front_matter'],
      [2, 'front_matter'],
      [3, 'front_matter'],
      [8, 'back_matter'],
      [9, 'back_matter'],
    ]);
    assert.equal(result.firstChapter, 3);
    assert.equal(result.pagesKept, 4);
  });

  it('keeps early pages when no chapter heading starts the main text', () => {
    const segments = pages([BODY, BODY, BODY]);
    assert.equal(clean(input(segments)).pagesRemoved, 0);
  });

  it('drops lines with URLs, emails, phone numbers, legal notices and marketing or second-person exclamations', () => {
    assert.equal(lineNoise('Visit https://example.org/course for updates.'), 'contact');
    assert.equal(lineNoise('See www.example.org.'), 'contact');
    assert.equal(lineNoise('Write to training@example.org with questions.'), 'contact');
    assert.equal(lineNoise('Phone: +51 1 555 0100'), 'contact');
    assert.equal(lineNoise('Tel. (01) 555-0100'), 'contact');
    assert.equal(lineNoise('Copyright 2026 Example Press.'), 'legal');
    assert.equal(lineNoise('All rights reserved.'), 'legal');
    assert.equal(lineNoise('Todos los derechos reservados.'), 'legal');
    assert.equal(lineNoise('ISBN 978-0-00-000000-0'), 'legal');
    assert.equal(lineNoise('Example Course is a registered trademark.'), 'legal');
    assert.equal(lineNoise('Your study guide is ready!'), 'marketing');
    assert.equal(lineNoise('Congratulations on finishing the module.'), 'marketing');
    assert.equal(lineNoise('¡Tu guía de estudio está lista!'), 'marketing');
    assert.equal(lineNoise('Visit our online store.'), 'marketing');
    // Ordinary teaching text stays.
    assert.equal(lineNoise('Between 1990 and 2000 most stations were automated.'), null);
    assert.equal(lineNoise('The lamp burns 3 litres of fuel each night.'), null);
    assert.equal(lineNoise('Warning: never climb the tower in a storm!'), null);
  });

  it('records each removed noise line with its reason and page', () => {
    const segments = pages([['Chapter 1 Basics', 'Contact the office at office@example.org.', ...BODY]]);
    const result = clean(input(segments));
    assert.deepEqual(
      result.removed.map((entry) => [entry.reason, entry.source.page, entry.sample]),
      [['contact', 1, 'Contact the office at office@example.org.']],
    );
  });

  it('normalises ligatures, quotes, spaces and soft hyphens without changing words', () => {
    assert.equal(cleanInline('The ﬁrst  “oﬃcial” lamp’s re­cord'), 'The first "official" lamp\'s record');
  });

  it('detects Spanish text', () => {
    const segments = pages([['Capítulo 1 Fundamentos', 'El faro es una torre con una luz que guía a los barcos durante la noche.', 'Los guardianes revisan la lámpara cada tarde antes de encenderla.']]);
    assert.equal(clean(input(segments)).language, 'es');
    assert.equal(clean(input(pages([BODY]))).language, 'en');
  });
});

describe('step C: structure', () => {
  it('joins wrapped lines into paragraphs and fixes end-of-line hyphenation', () => {
    const segments = pages([
      ['Chapter 1 Basics', 'The keeper reads the weather instruments every evening and writes the', 'values in the station log before the light is lit. The proce-', 'dure is reviewed every year.', 'Each station keeps a spare lamp.'],
    ]);
    const paras = structured(input(segments)).modules[0]!.sections[0]!.paras;
    assert.deepEqual(
      paras.map((para) => para.text),
      ['The keeper reads the weather instruments every evening and writes the values in the station log before the light is lit. The procedure is reviewed every year.', 'Each station keeps a spare lamp.'],
    );
  });

  it('keeps bullets (• ▪ – - *) and numbered items as list items, with their page', () => {
    const segments = pages([['Chapter 1 Basics', 'Check these items:', '• the lamp', '▪ the lens and', 'its frame', '– the fuel', '* the log'], ['1. Open the door.', '2) Climb the stairs.']]);
    const paras = structured(input(segments)).modules[0]!.sections[0]!.paras;
    assert.deepEqual(
      paras.map((para) => [para.kind, para.text, para.number, para.source.page]),
      [
        ['text', 'Check these items:', null, 1],
        ['bullet', 'the lamp', null, 1],
        ['bullet', 'the lens and its frame', null, 1],
        ['bullet', 'the fuel', null, 1],
        ['bullet', 'the log', null, 1],
        ['numbered', 'Open the door.', 1, 2],
        ['numbered', 'Climb the stairs.', 2, 2],
      ],
    );
  });

  it('takes modules from the PDF outline (level 1) and sections from level 2', async () => {
    const pdf = makeStructuredPdf(
      [
        [{ text: 'Getting started', size: 18, bold: true }, ...BODY, { text: 'First steps', size: 13, bold: true }, ...BODY],
        [{ text: 'Second topic', size: 13, bold: true }, ...BODY],
        [{ text: 'Advanced work', size: 18, bold: true }, ...BODY],
      ],
      { outline: [{ title: 'Getting started', page: 1, children: [{ title: 'First steps', page: 1 }, { title: 'Second topic', page: 2 }] }, { title: 'Advanced work', page: 3 }] },
    );
    const extraction = await extractDocument(new Uint8Array(pdf), 'pdf');
    assert.ok(extraction.ok);
    const value = input(extraction.segments, { structure: extraction.structure ?? null });
    const result = structured(value);
    assert.equal(result.source, 'outline');
    assert.deepEqual(
      result.modules.map((module) => [module.title, module.sections.map((section) => section.title)]),
      [
        ['Getting started', ['Getting started', 'First steps', 'Second topic']],
        ['Advanced work', ['Advanced work']],
      ],
    );
  });

  it('takes modules from headings (numbering and larger fonts) when there is no outline', async () => {
    const pdf = makeStructuredPdf([
      [{ text: 'Module 1: Getting started', size: 20, bold: true }, { text: '1.1 Lamps', size: 14, bold: true }, ...BODY],
      [{ text: '1.2 Lenses', size: 14, bold: true }, ...BODY],
      [{ text: 'Module 2: Storms', size: 20, bold: true }, ...BODY, { text: 'Safety drills', size: 11, bold: true }, ...BODY],
    ]);
    const extraction = await extractDocument(new Uint8Array(pdf), 'pdf');
    assert.ok(extraction.ok);
    // Captured hints: one [size, font] per line; the bold font differs from the body font.
    const hints = extraction.structure!.lineHints[0]!;
    assert.deepEqual(hints.map(([size]) => size), [20, 14, 11, 11, 11]);
    assert.notEqual(hints[0]![1], hints[2]![1]);
    const result = structured(input(extraction.segments, { structure: extraction.structure ?? null }));
    assert.equal(result.source, 'headings');
    assert.deepEqual(
      result.modules.map((module) => [module.title, module.sections.map((section) => section.title)]),
      [
        ['Module 1: Getting started', ['1.1 Lamps', '1.2 Lenses']],
        ['Module 2: Storms', ['Module 2: Storms', 'Safety drills']],
      ],
    );
  });

  it('falls back to text-only headings (numbering, Title Case) for documents extracted without hints', () => {
    const segments = pages([['Chapter 1 Basics', 'Safety At The Station', ...BODY], ['Chapter 2 Lamps', '2.1 Fuel', ...BODY]]);
    const result = structured(input(segments));
    assert.equal(result.source, 'headings');
    assert.deepEqual(
      result.modules.map((module) => [module.title, module.sections.map((section) => section.title)]),
      [
        ['Chapter 1 Basics', ['Safety At The Station']],
        ['Chapter 2 Lamps', ['2.1 Fuel']],
      ],
    );
  });

  it('makes one module, named after the document, when no chapters are detectable', () => {
    const result = structured(input(pages([BODY, BODY])));
    assert.equal(result.source, 'single');
    assert.deepEqual(result.modules.map((module) => module.title), ['Course notes']);
  });

  it('caps modules at 20 and sections at 15 by merging neighbours, never dropping text', () => {
    const name = (index: number) => `Topic ${String.fromCharCode(65 + (index % 26))}${index >= 26 ? 'x' : ''}`;
    const idea = (index: number) => `Sentence number ${index + 1} explains one more idea in full for the reader.`;
    // Long enough not to be merged as tiny modules (AP-REBUILD-01 C1, bookmarks.test.ts).
    const long = (index: number) => Array.from({ length: 15 }, (_, line) => idea(index * 100 + line));
    const chapters = pages(Array.from({ length: 25 }, (_, index) => [`Chapter ${index + 1} ${name(index)}`, ...long(index)]));
    const many = structured(input(chapters));
    assert.equal(many.modules.length, 20);
    // Evenly spread merges: chapters 4 and 5 share a module; the second chapter's title becomes its section title.
    assert.deepEqual(many.modules.slice(2, 4).map((module) => [module.title, module.sections.map((section) => section.title)]), [
      ['Chapter 3 Topic C', ['Chapter 3 Topic C']],
      ['Chapter 4 Topic D', ['Chapter 4 Topic D', 'Chapter 5 Topic E']],
    ]);
    const sections = pages([['Chapter 1 Basics', ...Array.from({ length: 20 }, (_, index) => [`1.${index + 1} Part`, idea(index)]).flat()]]);
    const one = structured(input(sections)).modules[0]!;
    assert.equal(one.sections.length, 15);
    const text = one.sections.flatMap((section) => section.paras.filter((para) => para.kind === 'text').map((para) => para.text));
    assert.equal(text.length, 20);
    const forty = pages(Array.from({ length: 40 }, (_, index) => [`Chapter ${index + 1} ${name(index)}`, ...long(index)]));
    assert.equal(structured(input(forty)).modules.length, 20);
  });

  it('reads DOCX heading styles and PPTX slide titles', async () => {
    const heading = (style: string, text: string) => `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const plain = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const bodyXml = [heading('Heading1', 'Getting started'), heading('Heading2', 'Lamps'), plain(BODY[0]!), heading('Heading1', 'Storms'), plain(BODY[1]!)].join('');
    const extraction = await extractDocument(new Uint8Array(makeZip(docxEntries([], { bodyXml }))), 'docx');
    assert.ok(extraction.ok);
    assert.deepEqual(extraction.structure?.headings, [
      { segmentIndex: 0, level: 1 },
      { segmentIndex: 1, level: 2 },
      { segmentIndex: 3, level: 1 },
    ]);
    const docx = structured(input(extraction.segments, { format: 'docx', structure: extraction.structure ?? null }));
    assert.deepEqual(
      docx.modules.map((module) => [module.title, module.sections.map((section) => section.title)]),
      [
        ['Getting started', ['Lamps']],
        ['Storms', ['Storms']],
      ],
    );
    const slides: DocumentSegment[] = [
      { index: 0, kind: 'slide', label: 'Slide 1', text: `Module 1 Basics\n${BODY[0]}` },
      { index: 1, kind: 'slide', label: 'Slide 2', text: `Lamps\n${BODY[1]}` },
      { index: 2, kind: 'slide', label: 'Slide 3', text: `Lenses\n${BODY[2]}` },
    ];
    const structure: DocumentStructure = { version: 1, outline: [], lineHints: [], headings: [], slideTitles: slides.map((slide) => ({ segmentIndex: slide.index, title: slide.text.split('\n')[0]! })) };
    const pptx = structured(input(slides, { format: 'pptx', structure }));
    assert.deepEqual(
      pptx.modules.map((module) => [module.title, module.sections.map((section) => section.title)]),
      [['Module 1 Basics', ['Module 1 Basics', 'Lamps', 'Lenses']]],
    );
  });
});

describe('step D: blocks and reading cards', () => {
  const para = (text: string, kind: Para['kind'] = 'text', number: number | null = null): Para => ({ kind, text, number, source: { segmentIndex: 0, label: 'Page 1', page: 1 } });

  it('makes term cards, steps, comparisons and tables only when the structure is clearly there', () => {
    const blocks = buildBlocks([
      para('Lamp room: The enclosed space at the top of the tower.'),
      para('Gallery: The narrow walkway around the outside of the lamp room.'),
      para('Open the door.', 'numbered', 1),
      para('Climb the stairs.', 'numbered', 2),
      para('Oil lamp vs Electric lamp'),
      para('An oil lamp burns paraffin and needs trimming every night.'),
      para('An electric lamp runs from the station batteries.'),
      para('Item | Count | Place'),
      para('Lamps | 4 | Store'),
      para('Lenses | 2 | Tower'),
      para('the first item', 'bullet'),
      para('the second item', 'bullet'),
      para('Check the fuel.', 'numbered', 3),
      para('A plain paragraph with no special structure at all.'),
    ]);
    assert.deepEqual(
      blocks.map((block) => block.kind),
      ['cards', 'steps', 'comparison', 'table', 'bullets', 'paragraph', 'paragraph'],
    );
    assert.deepEqual(blocks[0], {
      kind: 'cards',
      items: [
        { title: 'Lamp room', text: 'The enclosed space at the top of the tower.' },
        { title: 'Gallery', text: 'The narrow walkway around the outside of the lamp room.' },
      ],
      source: { segmentIndex: 0, label: 'Page 1', page: 1 },
    });
    assert.deepEqual((blocks[2] as { items: Array<{ title: string }> }).items.map((item) => item.title), ['Oil lamp', 'Electric lamp']);
    assert.deepEqual(blocks[3], { kind: 'table', header: ['Item', 'Count', 'Place'], rows: [['Lamps', '4', 'Store'], ['Lenses', '2', 'Tower']], source: blocks[3]!.source });
    // A lone numbered item keeps its number as written.
    assert.equal((blocks[5] as { text: string }).text, '3. Check the fuel.');
  });

  it('keeps more than six "Term: description" lines as plain paragraphs', () => {
    const blocks = buildBlocks(Array.from({ length: 7 }, (_, index) => para(`Term ${String.fromCharCode(65 + index)}: A description of this item in words.`)));
    assert.deepEqual([...new Set(blocks.map((block) => block.kind))], ['paragraph']);
  });

  it('groups blocks into reading cards of at most 120 words at paragraph boundaries', () => {
    const fifty = Array.from({ length: 5 }, () => 'The keeper checks the lamp and the lens before every night shift begins.').join(' ');
    const long = Array.from({ length: 20 }, (_, index) => `Sentence ${index + 1} tells the reader one more fact about the station.`).join(' ');
    const { cards, blocks } = readingCards(buildBlocks([para(fifty), para(fifty), para(fifty), para(long)]), 'm1s1');
    assert.ok(cards.every((card) => card.words <= 120), JSON.stringify(cards.map((card) => card.words)));
    assert.equal(blocks.map((block) => ('text' in block ? block.text : '')).join(' '), [fifty, fifty, fifty, long].join(' '));
    assert.deepEqual(cards.map((card) => card.id).slice(0, 2), ['m1s1c1', 'm1s1c2']);
  });

  it('splits sentences in English and Spanish without breaking abbreviations', () => {
    assert.deepEqual(sentences('Lamps burn oil, e.g. paraffin. They need care. ¿Qué es un faro? Es una torre.'), ['Lamps burn oil, e.g. paraffin.', 'They need care.', '¿Qué es un faro?', 'Es una torre.']);
  });
});

describe('step D: key terms', () => {
  it('finds English definition patterns', () => {
    assert.deepEqual(definitionOf('A fog signal is a sound device that warns vessels when visibility is low.'), { term: 'fog signal', abbreviation: null, definition: 'a sound device that warns vessels when visibility is low.' });
    assert.equal(definitionOf('Range light refers to a pair of lights that guide a vessel along a channel.')?.term, 'Range light');
    assert.equal(definitionOf('Telemetry means the automatic measurement and transmission of data from remote stations.')?.term, 'Telemetry');
    assert.equal(definitionOf('Station logging is defined as the daily recording of every event at the station.')?.term, 'Station logging');
    assert.deepEqual(definitionOf('Automatic identification system (AIS) is a tracking system that ships use to exchange positions.'), {
      term: 'Automatic identification system',
      abbreviation: 'AIS',
      definition: 'a tracking system that ships use to exchange positions.',
    });
  });

  it('finds Spanish definition patterns', () => {
    assert.equal(definitionOf('Una boya de recalada es una señal flotante que indica la entrada segura a un puerto.')?.term, 'boya de recalada');
    assert.equal(definitionOf('El faro se define como una torre con una luz potente que guía a los barcos de noche.')?.term, 'faro');
    assert.equal(definitionOf('La bitácora se refiere al registro diario de las guardias y del tiempo en la estación.')?.term, 'bitácora');
    assert.equal(definitionOf('El mantenimiento consiste en revisar cada lente, limpiar los prismas y anotar los resultados.')?.term, 'mantenimiento');
  });

  it('rejects pronouns, clauses, long terms and too short or too long definitions', () => {
    assert.equal(definitionOf('This is a very important topic for every keeper on the coast.'), null);
    assert.equal(definitionOf('It is a long process that takes many hours of careful work.'), null);
    assert.equal(definitionOf('There is a spare lamp in the store room on the lowest floor.'), null);
    assert.equal(definitionOf('Esto es una prueba que dura muchas horas de trabajo cuidadoso.'), null);
    assert.equal(definitionOf('A lamp is a light.'), null);
    assert.equal(definitionOf('The old brass lamp in the store room near the door is a spare that keepers use when the main lamp fails.'), null);
    assert.equal(definitionOf(`A lamp is a ${'very '.repeat(40)}bright light.`), null);
    assert.equal(definitionOf('For example, a lamp is a light that burns oil every night.'), null);
  });

  it('reads glossary entries, prefers them over running text, removes duplicates and attaches examples', () => {
    const block = (text: string) => ({ id: 'b', kind: 'paragraph' as const, text, source: { segmentIndex: 0, label: 'Page 1', page: 1 } });
    const section = (id: string, title: string | null, texts: string[]) => {
      const blocks = texts.map(block);
      return { id, title, blocks, records: sentenceRecords(blocks, id, 0) };
    };
    const terms = extractTerms([
      section('m1s1', 'Basics', [
        'A fog signal is a sound device that warns vessels when visibility is too low.',
        'For example, the keeper sounds the fog signal every two minutes in thick weather.',
        'A range light is a pair of lights that guide a vessel along a safe channel at night.',
        'A range light is a pair of lights that guide a vessel along a safe channel at night.',
      ]),
      section('m1s2', 'Glossary', ['Fog signal: A sound device used when visibility is too low to see the light.', 'Mantle: The woven sleeve that glows when heated by the flame of the burner.']),
    ]);
    assert.deepEqual(
      terms.map((term) => [term.term, term.glossary, term.sectionId]),
      [
        ['Fog signal', true, 'm1s2'],
        ['Range light', false, 'm1s1'],
        ['Mantle', true, 'm1s2'],
      ],
    );
    assert.equal(terms[0]!.example?.text, 'For example, the keeper sounds the fog signal every two minutes in thick weather.');
    assert.equal(terms[1]!.definition, 'A pair of lights that guide a vessel along a safe channel at night.');
    assert.equal(terms[1]!.quote, 'A range light is a pair of lights that guide a vessel along a safe channel at night.');
  });
});
