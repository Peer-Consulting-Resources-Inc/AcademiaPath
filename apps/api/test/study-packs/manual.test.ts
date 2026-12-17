/**
 * AP-STUDY-05 rules-v1 1.1.0 on text-only "slide-deck manuals" (no outline, no font hints: how documents uploaded
 * before AP-STUDY-01 are built). Synthetic EN and ES fixtures reproduce what a real 189-page manual showed: one
 * module instead of one per chapter, front and back matter kept, sentences cut by line removal, headings taken from
 * wrapped lines, junk key terms (names, labels, generic words, imperative headings, back-references, evaluations),
 * distractors that were names or labels, and key points starting with "They/These". Synthetic text only.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DocumentSegment } from '../../src/db/schema/index.js';
import { classifyHeadings, cleanDocument, linesOf } from '../../src/study-packs/clean.js';
import { definitionOf, isPersonName, lowercaseVocabulary, reverseDefinitionOf, startsWithPronoun, validDefinition, validTerm } from '../../src/study-packs/content.js';
import { buildStudyPack, rulesV1Generator } from '../../src/study-packs/generator.js';
import { structureDocument } from '../../src/study-packs/structure.js';
import { endsSentence, fold } from '../../src/study-packs/text.js';
import type { Block, StudyPack, StudyPackInput } from '../../src/study-packs/types.js';
import { slideDeckManual, slideDeckManualEs } from '../helpers/study-pack-fixtures.js';

const input = (segments: DocumentSegment[], extra: Partial<StudyPackInput> = {}): StudyPackInput => ({
  title: 'Manual',
  segments,
  format: 'pdf',
  structure: null,
  restoredPages: [],
  seed: 'ap-study-05',
  ...extra,
});
const pages = (texts: string[][]): DocumentSegment[] => texts.map((lines, index) => ({ index, kind: 'page', label: `Page ${index + 1}`, text: lines.join('\n') }));

const POINTING_BACK = /^(?:They|These|This|It|That|Those|Ellos|Ellas|Estos|Estas|Esto|Este|Esta)\b/;
const has = (list: string[], wanted: string) => list.some((entry) => fold(entry) === fold(wanted));
const blocksOf = (pack: StudyPack): Block[] => pack.modules.flatMap((module) => module.sections.flatMap((section) => section.cards.flatMap((card) => card.blocks)));
const allKeyPoints = (pack: StudyPack) => pack.modules.flatMap((module) => [module.keyTakeaway!, ...module.keyPoints, ...module.sections.flatMap((section) => section.keyPoints)]);

/** The checks both fixtures share: chapters, front and back matter, paragraphs, terms, key points and distractors. */
function checkManual(pack: StudyPack, fixture: ReturnType<typeof slideDeckManual> & { lineReasons: string[] }) {
  // 1. One module per chapter title page, the wrapped title joined.
  assert.equal(pack.structureSource, 'headings');
  assert.deepEqual(pack.modules.map((module) => module.title), fixture.chapters);

  // 2. Front matter before chapter 1, resources, talk lists and the closing pages removed (and restorable).
  assert.deepEqual(
    pack.removed.filter((entry) => entry.scope === 'page').map((entry) => [entry.source.page, entry.reason]),
    [...fixture.frontMatterPages.map((page) => [page, 'front_matter']), ...fixture.backMatterPages.map((page) => [page, 'back_matter'])],
  );

  // 3. No paragraph starts or ends mid-sentence; only whole noise lines were dropped.
  for (const block of blocksOf(pack)) {
    if (block.kind !== 'paragraph') continue;
    assert.match(block.text, /^[\p{Lu}\d"¿¡]/u, block.text);
    assert.ok(endsSentence(block.text) || /[:?]$/.test(block.text), block.text);
  }
  assert.deepEqual([...new Set(pack.removed.filter((entry) => entry.scope === 'line').map((entry) => entry.reason))].sort(), fixture.lineReasons);

  // 4. Sections: at most 10 words, no trailing comma or connector, never a sentence, never a recap page.
  for (const section of pack.modules.flatMap((module) => module.sections)) {
    if (!section.title) continue;
    assert.ok(section.title.split(/\s+/).length <= 10 && !/[,.]$/.test(section.title) && !/\s(?:of|the|and|to|in|a|de|la|el|y)$/i.test(section.title), section.title);
    assert.ok(!/^(?:let's recap|recap|summary|resumen|en resumen)!?$/i.test(section.title), section.title);
  }

  // 5. Key terms: no rejected kind, the reverse and new patterns found, no definition pointing back.
  const terms = pack.modules.flatMap((module) => module.keyTerms);
  const names = terms.map((term) => term.term);
  for (const rejected of fixture.rejectedTerms) assert.ok(!has(names, rejected), `${rejected} must not be a key term`);
  for (const wanted of [...fixture.reverseTerms, ...fixture.patternTerms]) assert.ok(has(names, wanted), `${wanted} must be a key term (found ${names.join(', ')})`);
  for (const term of terms) {
    assert.ok(!startsWithPronoun(term.definition), term.definition);
    assert.ok(!/^Step\b|^Paso\b/i.test(term.term), term.term);
    assert.ok(fold(term.quote).includes(fold(term.definition).replace(/\.$/, '')), `${term.term}: the definition is quoted from the document`);
  }

  // 7. Key points and takeaways never point back and are never questions; the takeaway is the first recap bullet.
  for (const item of allKeyPoints(pack)) {
    assert.ok(!POINTING_BACK.test(item.text), item.text);
    assert.ok(!/\?$/.test(item.text) && !/^¿/.test(item.text), item.text);
  }
  assert.deepEqual(pack.modules.map((module) => module.keyTakeaway?.text), fixture.recapFirst);

  // 6. Distractors are concepts like the answer: never a rejected term, a name or a label.
  for (const question of pack.modules.flatMap((module) => module.questions)) {
    const options = question.kind === 'definition_for_term' ? [] : question.options;
    for (const option of options) {
      assert.ok(has(names, option), `${option} is a key term`);
      assert.ok(!has(fixture.rejectedTerms, option), option);
    }
  }
  return { names, terms };
}

describe('AP-STUDY-05: English slide-deck manual (40 text-only pages)', () => {
  const fixture = { ...slideDeckManual(), lineReasons: ['contact', 'header_footer', 'page_number'] };
  const built = buildStudyPack(input(fixture.segments));
  const { pack } = built;

  it('builds one module per chapter, removes front and back matter, and keeps every sentence whole', () => {
    checkManual(pack, fixture);
    const reading = JSON.stringify(pack.modules);
    // A wrapped line with "®" or a web address inside a sentence is kept; a line that is only an address is not.
    assert.ok(reading.includes('runs a public data lab that is currently located in Sunrise, Florida. The lab publishes'), 'the ® line is kept');
    assert.ok(reading.includes('publishes them at https://cityflow.example/open-data every five minutes'), 'the address inside a sentence is kept');
    assert.ok(!reading.includes('northwind-learning.example/datasets'));
    assert.deepEqual(
      pack.removed.filter((entry) => entry.reason === 'contact').map((entry) => entry.sample),
      ['https://northwind-learning.example/datasets'],
    );
    // A body line is never a heading ("Northland Ministry of Education in 2013. Three years").
    assert.ok(reading.includes('first proposed by the Northland Ministry of Education in 2013. Three years later, most schools'));
    // Front matter is restorable as before.
    const restored = buildStudyPack(input(fixture.segments, { restoredPages: [1] })).pack;
    assert.ok(!restored.removed.some((entry) => entry.scope === 'page' && entry.source.page === 1));
  });

  it('takes slide titles from the last line, merges a title repeated on consecutive pages, and keeps recaps out of sections', () => {
    assert.deepEqual(
      pack.modules[0]!.sections.map((section) => section.title),
      ['What is Data Analysis?', 'Why are they important?', 'Data in Daily Life', 'Types of Data', 'Reading a Chart', 'Open Data Services', 'A Short History of Open Data', 'The Analysis Cycle', 'Key Ideas'],
    );
    assert.equal(pack.modules[0]!.sections[0]!.source.page, 6);
  });

  it('finds reverse definitions and new patterns, and quotes the previous sentence when the subject points back', () => {
    const terms = pack.modules.flatMap((module) => module.keyTerms);
    const byName = (name: string) => terms.find((term) => term.term === name)!;
    assert.deepEqual([byName('Data analysis').definition, byName('Data cleaning').definition], [
      'Examining facts and figures to answer a clear question.',
      'The process of checking records for errors and gaps before analysis.',
    ]);
    assert.deepEqual([byName('Data pooling').definition, byName('Data pooling').quote], [
      'Analysts sometimes combine several small samples into one larger sample.',
      'Analysts sometimes combine several small samples into one larger sample. This technique is known as data pooling.',
    ]);
    assert.equal(byName('Data exploration').definition, 'Analysts first look at each column to see its range, its gaps and its unusual values.');
    assert.equal(byName('High error rate').definition, 'The model often gives wrong answers on new data.');
  });

  it('puts the recap bullets first, then the definition sentences, in the module key points', () => {
    assert.deepEqual(
      pack.modules[0]!.keyPoints.slice(0, 2).map((item) => item.text),
      ['Clear questions make every later step of an analysis easier.', 'Dashboards help a team follow the figures that matter most.'],
    );
    assert.equal(pack.modules[0]!.keyPoints[2]!.text, 'Data analysis simply means examining facts and figures to answer a clear question.');
  });

  it('records generator 1.1.0 and builds byte-identical JSON (pinned hash, updated on purpose when the rules change)', () => {
    assert.equal(rulesV1Generator.version, '1.1.0');
    assert.equal(pack.generatorVersion, '1.1.0');
    assert.equal(buildStudyPack(structuredClone(input(fixture.segments))).sha256, built.sha256);
    assert.equal(built.sha256, PINNED.en);
  });
});

describe('AP-STUDY-05: Spanish slide-deck manual (15 text-only pages)', () => {
  const fixture = { ...slideDeckManualEs(), lineReasons: ['header_footer', 'page_number'] };
  const built = buildStudyPack(input(fixture.segments));
  const { pack } = built;

  it('builds "Capítulo N" and numbered chapters, removes front and back matter, and keeps every sentence whole', () => {
    assert.equal(pack.language, 'es');
    checkManual(pack, fixture);
    assert.deepEqual(pack.modules.map((module) => module.sections.map((section) => section.title)), [
      ['¿Qué es el análisis de datos?', 'Conceptos clave'],
      ['Limpieza de los datos', 'Exploración de los datos'],
    ]);
  });

  it('finds "se conoce como", "se denomina" and "llamadas" terms, and strips "simplemente" from the term', () => {
    const terms = pack.modules.flatMap((module) => module.keyTerms);
    const byName = (name: string) => terms.find((term) => term.term === name)!;
    assert.equal(byName('Análisis de datos').definition, 'Examinar hechos y cifras para responder una pregunta clara.');
    assert.equal(byName('Limpieza de datos').definition, 'El proceso de revisar los registros para encontrar errores antes del análisis.');
    assert.equal(byName('Agrupación de datos').definition, 'Los analistas combinan varias muestras pequeñas en una sola muestra mayor.');
    assert.equal(byName('Imputación estadística').definition, 'Algunos equipos completan los valores faltantes con herramientas estadísticas.');
  });

  it('builds byte-identical JSON (pinned hash)', () => {
    assert.equal(buildStudyPack(structuredClone(input(fixture.segments))).sha256, built.sha256);
    assert.equal(built.sha256, PINNED.es);
  });
});

describe('AP-STUDY-05: rules', () => {
  const structured = (segments: DocumentSegment[]) => {
    const value = input(segments);
    const lines = linesOf(value.segments, null);
    classifyHeadings(lines, 'pdf', null);
    return structureDocument(cleanDocument(value, lines, []), null, value.title);
  };
  const body = ['The keeper reads the instruments every evening before the light is lit.', 'Every change to the routine is written down for the next keeper.'];

  it('starts a module only on chapter title pages whose numbers increase', () => {
    const result = structured(
      pages([
        ['1. Basics of Station', 'Work'],
        body,
        ['2. Lamps and', 'Lenses'],
        body,
        ['1. Review'],
        body,
        ['Chapter 3', 'Storms'],
        body,
      ]),
    );
    assert.deepEqual(result.modules.map((module) => module.title), ['1. Basics of Station Work', '2. Lamps and Lenses', 'Chapter 3 Storms']);
    // "1. Review" does not increase the numbering, so its page stays in chapter 2.
    assert.ok(result.modules[1]!.sections.some((section) => section.paras.some((para) => para.kind === 'numbered' && para.number === 1 && para.text === 'Review')));
  });

  it('removes closing "Thanks…" and "Follow us…" pages, but not a content page that starts with "Thanks to…"', () => {
    const result = structured(
      pages([
        ['1. Basics of', 'Station Work'],
        body,
        ['2. Lamps and', 'Lenses'],
        ['Thanks to the new sensors, keepers now read the wind every hour.', ...body],
        ['Thank you for studying with us!', 'We hope the course helps you.'],
        ['Follow us for new lessons every week.'],
      ]),
    );
    const text = JSON.stringify(result.modules);
    assert.ok(text.includes('Thanks to the new sensors') && !text.includes('Thank you for studying') && !text.includes('Follow us'));
  });

  it('never takes a heading from a line that continues the previous one or from a body line', () => {
    const result = structured(
      pages([
        ['Chapter 1 Basics', 'The district office reviews these records and shares the', 'Lessons With All Stations', 'along the coast every quarter.'],
        ['The scheme was proposed by the', 'Northland Ministry of Education in 2013. Three years', 'later, every station had joined it.'],
      ]),
    );
    assert.deepEqual(result.modules[0]!.sections.map((section) => section.title), [null]);
  });

  it('keeps a wrapped line with ® or an address inside a sentence; drops whole addresses and legal notices', () => {
    const value = input(
      pages([
        [
          'Chapter 1 Basics',
          'Northwind® runs a public data lab that is currently located in Sunrise,',
          'Florida. The lab tests every exercise before release.',
          'https://example.org/datasets',
          'Copyright 2026 Example Press. All rights reserved.',
          'CityFlow™ publishes the readings every five minutes for anyone to use.',
        ],
      ]),
    );
    const lines = linesOf(value.segments, null);
    classifyHeadings(lines, 'pdf', null);
    const result = cleanDocument(value, lines, []);
    assert.deepEqual(result.lines.map((line) => line.text).slice(1), [
      'Northwind® runs a public data lab that is currently located in Sunrise,',
      'Florida. The lab tests every exercise before release.',
      'CityFlow™ publishes the readings every five minutes for anyone to use.',
    ]);
    assert.deepEqual(result.removed.map((entry) => entry.reason), ['contact', 'legal']);
  });

  it('strips adverbs between a term and its verb, and reads plural, "can refer to", "involves", "indicates" and "is about"', () => {
    assert.equal(definitionOf('The cloud simply means storing files on computers that someone else runs.')?.term, 'cloud');
    assert.equal(definitionOf('Telemetry basically refers to the automatic measurement of data from remote stations.')?.term, 'Telemetry');
    assert.deepEqual(definitionOf('Range lights are lamps that guide a vessel along a safe channel at night.'), { term: 'Range lights', abbreviation: null, definition: 'lamps that guide a vessel along a safe channel at night.' });
    assert.equal(definitionOf('Students are expected to submit the log before the end of the shift.'), null);
    assert.equal(definitionOf('Station logging can refer to recording every event at the station in order.')?.term, 'Station logging');
    assert.equal(definitionOf('Lens care involves wiping, inspecting and polishing every prism before dusk.')?.term, 'Lens care');
    assert.deepEqual(definitionOf('A falling barometer indicates that a storm is likely within the next day.'), { term: 'falling barometer', abbreviation: null, definition: 'a storm is likely within the next day.' });
    assert.equal(definitionOf('Weather routing is about choosing the safest course for the expected conditions.')?.term, 'Weather routing');
    assert.equal(definitionOf('El mantenimiento simplemente significa revisar cada lente y anotar los resultados del día.')?.term, 'mantenimiento');
  });

  it('reads reverse definitions ("known as", "called", "se conoce como", "se denomina", "llamado")', () => {
    assert.deepEqual(reverseDefinitionOf('The practice of rotating the lens by hand during a power cut is known as manual rotation.', null), {
      term: 'manual rotation',
      definition: 'The practice of rotating the lens by hand during a power cut.',
      quote: 'The practice of rotating the lens by hand during a power cut is known as manual rotation.',
    });
    const previous = 'Attackers add tiny changes to an image so that a model labels it wrongly.';
    assert.deepEqual(reverseDefinitionOf('This type of attack is known as an adversarial attack.', previous), { term: 'adversarial attack', definition: previous, quote: `${previous} This type of attack is known as an adversarial attack.` });
    assert.equal(reverseDefinitionOf('This type of attack is known as an adversarial attack.', null), null);
    assert.equal(reverseDefinitionOf('Keepers adapt a general routine to one narrow station with a technique known as local tuning.', null)?.term, 'local tuning');
    assert.equal(reverseDefinitionOf('This examination is called data exploration or data mining.', 'Analysts first look at each column to see its range and its gaps.')?.term, 'data exploration');
    assert.equal(reverseDefinitionOf('Researchers fill the gaps with statistical tools known as statistical imputation.', null)?.term, 'statistical imputation');
    assert.equal(reverseDefinitionOf('El proceso de revisar cada lente antes del anochecer se conoce como ronda de lentes.', null)?.term, 'ronda de lentes');
    assert.equal(reverseDefinitionOf('El registro diario de las guardias y del tiempo se denomina bitácora.', null)?.term, 'bitácora');
    assert.equal(reverseDefinitionOf('Los guardianes anotan el viento con instrumentos llamados anemómetros.', null)?.term, 'anemómetros');
  });

  it('rejects names, labels, generic words, back-references, evaluations and runs of labels', () => {
    const vocabulary = lowercaseVocabulary(['the lens and the lamp room are cleaned every night by the keeper']);
    assert.ok(isPersonName('Elena Ruiz', vocabulary));
    assert.ok(!isPersonName('Lamp Room', vocabulary), 'words the document writes in lowercase are common nouns');
    for (const term of ['Step 4', 'Step n-3', 'Paso 2', 'Figure 3', 'Result', 'Example', 'Goal', 'Answer', 'Idea', 'Option', 'Thing', 'Ejemplo', 'Resultado']) assert.ok(!validTerm(term), term);
    assert.ok(validTerm('Range light'));
    for (const definition of [
      'This shows how often a model gives the right answer.',
      'They are the people who look after the station at night.',
      'Esto permite detectar los problemas antes de que sean costosos.',
      'An important consideration in every project that relies on records.',
      'A major research topic in many computer science departments.',
      'A significant accomplishment for the whole team that year.',
      'One of the oldest uses of pattern matching in computing.',
      'Step 1: open the door. Step 2: climb the stairs to the top.',
    ]) {
      assert.ok(!validDefinition(definition), definition);
    }
    assert.ok(validDefinition('One of the outer glass bands that catches stray light and sends it toward the sea.'), 'a classifying "one of" is a definition');
  });

  it('never uses a pronoun-led or question sentence as a key point', () => {
    assert.ok(startsWithPronoun('They help managers decide.') && startsWithPronoun('Estos datos ayudan.') && !startsWithPronoun('IT teams help managers decide.'));
  });
});

/** Pinned pack hashes of the fixtures with rules-v1 1.1.0: a rule change must update them on purpose. */
const PINNED = {
  en: 'ef758542488c94b76dccf55f23853ba1d4634e601a24c906aa17f3cb7ff62bdc',
  es: '3a55d82885b27d23c352bd1e9206237e7a017083ab17d7419ea073f371052285',
};
