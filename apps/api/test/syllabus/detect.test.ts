/**
 * AP-SETUP-01 syllabus detection, without a database: module headings (also joined into a body line), topics (split
 * when run together), sessions inside a module, and the syllabus's own parts shown as "not used". Synthetic text only.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DocumentSegment } from '../../src/db/schema/index.js';
import { extractDocument } from '../../src/documents/extract.js';
import { detectSyllabus, MAX_TOPICS, splitTitle, splitTopics } from '../../src/syllabus/detect.js';
import { SYLLABUS_EXPECTED, syllabusPdf, syllabusSegments } from '../helpers/syllabus-fixtures.js';

const pages = (texts: string[][]): DocumentSegment[] => texts.map((lines, index) => ({ index, kind: 'page', label: `Page ${index + 1}`, text: lines.join('\n') }));
const shape = (segments: DocumentSegment[]) => detectSyllabus(segments, null).modules.map((module) => ({ number: module.number, title: module.title, topics: module.topics }));

describe('syllabus detection (AP-SETUP-01)', () => {
  for (const locale of ['en', 'es'] as const) {
    it(`finds the modules, their topics and the unused parts of the ${locale.toUpperCase()} syllabus`, () => {
      const detected = detectSyllabus(syllabusSegments(locale), null);
      assert.equal(detected.language, locale);
      assert.deepEqual(
        detected.modules.map((module) => ({ number: module.number, title: module.title, topics: module.topics })),
        SYLLABUS_EXPECTED[locale].modules,
      );
      assert.deepEqual(detected.unused.map((part) => part.title), SYLLABUS_EXPECTED[locale].unused);
      // Each part keeps its text, and each module its page.
      assert.ok(detected.unused.every((part, index) => index === 0 || part.lines.length === 1));
      assert.deepEqual(detected.modules.map((module) => module.source.page), [2, 3, 4]);
      // Running footers and page numbers never become topics.
      assert.ok(!JSON.stringify(detected).includes('Course syllabus') && !JSON.stringify(detected).includes('· Sílabo'));
    });

    it(`reads the ${locale.toUpperCase()} syllabus the same way from an uploaded PDF`, async () => {
      const extraction = await extractDocument(new Uint8Array(syllabusPdf(locale)), 'pdf');
      assert.ok(extraction.ok);
      const detected = detectSyllabus(extraction.segments, extraction.structure ?? null);
      assert.deepEqual(
        detected.modules.map((module) => ({ number: module.number, title: module.title, topics: module.topics })),
        SYLLABUS_EXPECTED[locale].modules,
      );
    });
  }

  it('splits run-together topics at sentence ends and where a capitalised word follows a lowercase word (3+ words each side)', () => {
    assert.deepEqual(splitTopics('Types of data and their uses Collecting data from surveys and sensors'), ['Types of data and their uses', 'Collecting data from surveys and sensors']);
    assert.deepEqual(splitTopics('Checking data quality. Documenting every change in a log.'), ['Checking data quality.', 'Documenting every change in a log.']);
    // Fewer than 3 words on a side, a linking word before the capital, or an acronym: no split.
    assert.deepEqual(splitTopics('Using pivot Tables'), ['Using pivot Tables']);
    assert.deepEqual(splitTopics('Data analysis with Python and Excel'), ['Data analysis with Python and Excel']);
    assert.deepEqual(splitTopics('Reading the ROI report every month'), ['Reading the ROI report every month']);
    assert.deepEqual(splitTopics('Tipos de datos y sus usos Recolección de datos con encuestas'), ['Tipos de datos y sus usos', 'Recolección de datos con encuestas']);
  });

  it('separates a heading title from a topic joined to it', () => {
    assert.deepEqual(splitTitle('Preparing Data Cleaning records and removing duplicates'), { title: 'Preparing Data', rest: 'Cleaning records and removing duplicates' });
    assert.deepEqual(splitTitle('Foundations of Data Analysis'), { title: 'Foundations of Data Analysis', rest: '' });
    assert.deepEqual(splitTitle('Introduction to Python programming'), { title: 'Introduction to Python programming', rest: '' });
    assert.deepEqual(splitTitle('Preparación de Datos Limpieza de registros'), { title: 'Preparación de Datos', rest: 'Limpieza de registros' });
  });

  it('reads headings with any separator, Roman numerals and a title on the next line; a sentence about a module is not a heading', () => {
    const result = shape(
      pages([
        ['Unit I - Basics', '• Lamps and lenses', 'See Unit 2 for the storm drills.', 'Unit 2 covers the storm drills in detail.'],
        ['Unit II.', 'Storm Drills', '• Closing the shutters', 'Unit 3: Records', '• Writing the log'],
      ]),
    );
    assert.deepEqual(result, [
      { number: 1, title: 'Basics', topics: ['Lamps and lenses', 'See Unit 2 for the storm drills.', 'Unit 2 covers the storm drills in detail.'] },
      { number: 2, title: 'Storm Drills', topics: ['Closing the shutters'] },
      { number: 3, title: 'Records', topics: ['Writing the log'] },
    ]);
  });

  it('makes sessions the modules when there are no modules, and keeps sessions inside weeks as topics', () => {
    assert.deepEqual(
      shape(pages([['Session 1: Basics', 'Lamps and lenses', 'Session 2: Storms', 'Closing the shutters']])).map((module) => module.title),
      ['Basics', 'Storms'],
    );
    assert.deepEqual(shape(pages([['Week 1: Basics', 'Session 1: Lamps', 'Session 2: Lenses', 'Week 2: Storms', 'Session 3: Shutters']])), [
      { number: 1, title: 'Basics', topics: ['Session 1: Lamps', 'Session 2: Lenses'] },
      { number: 2, title: 'Storms', topics: ['Session 3: Shutters'] },
    ]);
  });

  it('joins wrapped topic lines, merges a module listed again (contents page, then body), and keeps at most 20 topics', () => {
    const many = Array.from({ length: 25 }, (_, index) => `• Topic number ${index + 1} of the long module`);
    const detected = detectSyllabus(
      pages([
        ['Module 1: Basics ........ 2', 'Module 2: Long ........ 3'],
        ['Module 1: Basics', '• Reading the instruments every evening and writing', 'the values in the station log'],
        ['Module 2: Long', ...many],
      ]),
      null,
    );
    assert.deepEqual(detected.modules.map((module) => [module.title, module.topics.length, module.truncated]), [
      ['Basics', 1, false],
      ['Long', MAX_TOPICS, true],
    ]);
    assert.equal(detected.modules[0]!.topics[0], 'Reading the instruments every evening and writing the values in the station log');
  });

  it('finds no module in a document without module headings, and shows its text as not used', () => {
    const detected = detectSyllabus(pages([['Course notes', 'The keeper reads the instruments every evening.']]), null);
    assert.deepEqual(detected.modules, []);
    assert.deepEqual(detected.unused.map((part) => [part.title, part.lines]), [['Course notes', ['The keeper reads the instruments every evening.']]]);
  });
});
