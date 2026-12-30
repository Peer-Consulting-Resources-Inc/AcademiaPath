/**
 * AP-STUDY-01: the `rules-v1` study pack generator (the only implementation of StudyPackGenerator). Deterministic: the
 * same input and generator version give byte-identical JSON (seeded ordering, no clock, no randomness, no network).
 */
import { createHash } from 'node:crypto';
import type { DocumentStructure } from '../db/schema/index.js';
import { classifyHeadings, cleanDocument, cleanExtraction, languageOf, linesOf, type CleanResult } from './clean.js';
import {
  buildBlocks,
  buildFlashcards,
  candidatesOf,
  extractTerms,
  isKeyPointCandidate,
  lowercaseVocabulary,
  offTopicTerm,
  pickSentences,
  readingCards,
  recapRecords,
  scorer,
  sentenceRecords,
  toItem,
  type SentenceRecord,
} from './content.js';
import { repairLigatures } from './ligatures.js';
import { balanceAcronyms } from './practice.js';
import { buildQuestions, COURSE_TERM, emptyRejections, QUALITY_GATES } from './questions.js';
import { outlineChapters, structureDocument } from './structure.js';
import { cleanInline, fold, overlapRatio, phraseKey, seeded, significant, wordCount } from './text.js';
import { weakTerms } from './weak-terms.js';
import {
  PACK_LIMITS,
  STUDY_PACK_SCHEMA_VERSION,
  type KeyTerm,
  type Module,
  type ModuleFlag,
  type PackLanguage,
  type PracticeTest,
  type Section,
  type StudyPack,
  type StudyPackGenerator,
  type StudyPackInput,
} from './types.js';

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/**
 * AP-STUDY-05: the module's takeaway and key points, in priority order: its recap bullets, then its definition
 * sentences, then its best-ranked sentences; never two that say the same thing. The takeaway is the first recap bullet,
 * otherwise the first definition sentence, otherwise the best-ranked sentence.
 */
function moduleHighlights(
  recap: SentenceRecord[],
  definitions: SentenceRecord[],
  records: SentenceRecord[],
  rank: (record: SentenceRecord) => number,
  count: number,
): { takeaway: SentenceRecord | null; keyPoints: SentenceRecord[] } {
  const ranked = records.filter(isKeyPointCandidate).sort((a, b) => rank(b) - rank(a) || a.order - b.order);
  const picked: SentenceRecord[] = [];
  for (const record of [...recap, ...definitions, ...ranked]) {
    if (picked.length > count) break;
    if (picked.some((other) => fold(other.text) === fold(record.text) || overlapRatio(other.terms, record.terms) >= 0.5)) continue;
    picked.push(record);
  }
  const [takeaway = null, ...keyPoints] = picked;
  return { takeaway, keyPoints: keyPoints.slice(0, count) };
}
const minutes = (words: number) => Math.max(1, Math.ceil(words / 200));

/** Practice test sizes for `count` questions: 10 + 10, else two even halves of at least 5, else one test of 5–9. */
export function practiceSizes(count: number): number[] {
  if (count >= PACK_LIMITS.practiceQuestions * 2) return [PACK_LIMITS.practiceQuestions, PACK_LIMITS.practiceQuestions];
  if (count >= PACK_LIMITS.minPracticeQuestions * 2) return [Math.ceil(count / 2), Math.floor(count / 2)];
  if (count >= PACK_LIMITS.minPracticeQuestions) return [count];
  return [];
}

const repairedOutline = (outline: DocumentStructure['outline'], language: PackLanguage) => outline.map((entry) => ({ ...entry, title: repairLigatures(cleanInline(entry.title), language) }));

/** AP-REBUILD-01 C1: the course's other terms as wrong answers: in this language, and none that this document has. */
function courseTermsOf(input: StudyPackInput, language: PackLanguage, own: readonly KeyTerm[]): KeyTerm[] {
  const known = new Set(own.map((term) => phraseKey(term.term)));
  return (input.courseTerms ?? [])
    .filter((term) => {
      const key = phraseKey(term.term);
      return term.language === language && key && !known.has(key) && known.add(key);
    })
    .slice(0, PACK_LIMITS.courseTerms)
    .map(({ term, definition, quote }, index) => ({ id: `${COURSE_TERM}${index + 1}`, term, definition, quote, source: null, sectionId: '', example: null, glossary: false, excluded: false, edited: false }));
}

/** The lines of the text extracted at upload, with the outline's titles repaired like the text. */
function cleanText(input: StudyPackInput): { clean: CleanResult; structure: DocumentStructure | null } {
  const lines = linesOf(input.segments, input.structure);
  const structure = input.structure && { ...input.structure, outline: repairedOutline(input.structure.outline, languageOf(lines.map((line) => line.text))) };
  classifyHeadings(lines, input.format, structure);
  return { clean: cleanDocument(input, lines, outlineChapters(structure).map((entry) => entry.page)), structure };
}

/** The blocks the PDF reader found (AP-REBUILD-01B); its outline is repaired already. */
function cleanRead(input: StudyPackInput, extracted: NonNullable<StudyPackInput['extracted']>): { clean: CleanResult; structure: DocumentStructure } {
  return { clean: cleanExtraction(extracted, input.segments, input.restoredPages), structure: { version: 1, lineHints: [], headings: [], slideTitles: [], ...input.structure, outline: extracted.outline } };
}

function build(input: StudyPackInput): StudyPack {
  const { clean, structure } = input.extracted ? cleanRead(input, input.extracted) : cleanText(input);
  const structured = structureDocument(clean, structure, input.title);
  const rejected = emptyRejections();
  // AP-STUDY-05: words the document writes in lowercase tell person names apart from concepts.
  const vocabulary = lowercaseVocabulary(clean.lines.map((line) => line.text));

  // First pass: blocks, cards and sentences of every section; key terms of every module.
  const drafts = structured.modules.map((raw, moduleIndex) => {
    const moduleId = `m${moduleIndex + 1}`;
    let order = 0;
    const sections = raw.sections.map((rawSection, sectionIndex) => {
      const id = `${moduleId}s${sectionIndex + 1}`;
      const { cards, blocks, words } = readingCards(buildBlocks(rawSection.paras), id);
      const records = sentenceRecords(blocks, id, order);
      order += records.length;
      return { id, raw: rawSection, cards, blocks, words, records };
    });
    const extracted = extractTerms(
      sections.map((section) => ({ id: section.id, title: section.raw.title, blocks: section.blocks, records: section.records })),
      vocabulary,
    );
    // AP-STUDY-07B: a proper noun the module mentions only once (a show in an anecdote) is neither a term nor a key point.
    const texts = sections.flatMap((section) => section.records.map((record) => record.text));
    const offTopic = extracted.filter((term) => offTopicTerm(term, texts, vocabulary));
    const offTopicTexts = new Set(offTopic.flatMap((term) => texts.filter((text) => term.quote.includes(text))).map(fold));
    const terms: KeyTerm[] = extracted
      .filter((term) => !offTopic.includes(term))
      .map(({ bare: _bare, ...term }, index) => ({ ...term, id: `${moduleId}-term${index + 1}`, excluded: false, edited: false }));
    return { moduleId, raw, sections, terms, offTopicTexts };
  });
  // Terms students never see are neither asked nor offered as an answer.
  const askable = new Map(
    drafts.map(({ moduleId, raw, sections, terms }) => {
      const weak = weakTerms({ title: raw.title, keyTerms: terms, sections: sections.map((section) => ({ id: section.id, title: section.raw.title })) });
      return [moduleId, terms.filter((term) => !weak.has(term.id))] as const;
    }),
  );
  const ownTerms = [...askable.values()].flat();
  const answerTerms = [...ownTerms, ...courseTermsOf(input, clean.language, ownTerms)];

  const modules: Module[] = drafts.map(({ moduleId, raw, sections, terms, offTopicTexts }, moduleIndex) => {
    const records: SentenceRecord[] = sections.flatMap((section) => section.records).filter((record) => !offTopicTexts.has(fold(record.text)));
    const definitions = new Set(terms.filter((term) => !term.glossary).map((term) => term.quote));
    const rank = scorer(records, definitions);
    const moduleCount = clamp(Math.round(candidatesOf(records) / 10), PACK_LIMITS.moduleKeyPoints[0], PACK_LIMITS.moduleKeyPoints[1]);
    const definitionRecords = terms
      .filter((term) => !term.glossary)
      // Generated terms always have a source (only team terms may not, and they are added later).
      .map((term): SentenceRecord => records.find((record) => record.text === term.quote) ?? { text: term.quote, source: term.source!, sectionId: term.sectionId, order: records.length, first: false, terms: significant(term.quote) })
      .filter(isKeyPointCandidate);
    const highlights = moduleHighlights(recapRecords(raw.recap, records.length), definitionRecords, records, rank, moduleCount);
    const takeaway = highlights.takeaway;
    const keyPoints = highlights.keyPoints.map((record, index) => toItem(record, `${moduleId}-kp${index + 1}`));

    const random = seeded(input.seed, moduleId);
    const built = buildQuestions(moduleId, askable.get(moduleId)!, answerTerms, random, vocabulary);
    for (const gate of QUALITY_GATES) rejected[gate] += built.rejected[gate];
    const questions = built.questions;

    // Quick checks: one question per section from that section (a term-for-definition question when there is one).
    const used = new Set<string>();
    const outSections: Section[] = sections.map((section) => {
      const own = questions.filter((question) => question.sectionId === section.id && !used.has(question.id));
      const check = own.find((question) => question.kind === 'term_for_definition') ?? own[0] ?? null;
      if (check) used.add(check.id);
      const count = clamp(Math.floor(candidatesOf(section.records) / 3), PACK_LIMITS.sectionKeyPoints[0], PACK_LIMITS.sectionKeyPoints[1]);
      return {
        id: section.id,
        title: section.raw.title,
        source: section.raw.source,
        readingMinutes: minutes(section.words),
        keyPoints: pickSentences(section.records, count, rank, offTopicTexts).map((record, index) => toItem(record, `${section.id}-kp${index + 1}`)),
        cards: section.cards,
        quickCheckId: check?.id ?? null,
        excluded: false,
        edited: false,
      };
    });

    // Two practice tests with no question in both, and at most a third about acronyms while there are others.
    const practiceTests: PracticeTest[] = [];
    const practice = balanceAcronyms(questions);
    let offset = 0;
    practiceSizes(practice.length).forEach((size, index) => {
      practiceTests.push({ id: `${moduleId}-pt${index + 1}`, questionIds: practice.slice(offset, offset + size).map((question) => question.id) });
      offset += size;
    });
    const flags: ModuleFlag[] = [];
    if (!terms.length) flags.push('no_terms');
    if (questions.length < PACK_LIMITS.practiceQuestions * 2) flags.push('few_questions');
    if (practiceTests.length === 1) flags.push('one_practice_test');
    if (!practiceTests.length) flags.push('no_practice_test');

    return {
      id: moduleId,
      number: moduleIndex + 1,
      title: raw.title,
      source: raw.source,
      readingMinutes: minutes(sections.reduce((sum, section) => sum + section.words, 0)),
      keyTakeaway: takeaway ? toItem(takeaway, `${moduleId}-kt`) : null,
      keyPoints,
      sections: outSections,
      keyTerms: terms,
      flashcards: buildFlashcards(terms, moduleId),
      questions,
      practiceTests,
      bankIds: questions.map((question) => question.id),
      flags,
      excluded: false,
      edited: false,
    };
  });

  const bankSize = modules.reduce((sum, module) => sum + module.bankIds.length, 0);
  const count = <T>(pick: (module: Module) => T[]) => modules.reduce((sum, module) => sum + pick(module).length, 0);
  return {
    schemaVersion: STUDY_PACK_SCHEMA_VERSION,
    generator: rulesV1Generator.id,
    generatorVersion: rulesV1Generator.version,
    language: clean.language,
    structureSource: structured.source,
    modules,
    mockExam: { questionCount: Math.min(PACK_LIMITS.mockExamMax, bankSize), timeLimitMinutes: PACK_LIMITS.mockExamMinutes, passPercent: PACK_LIMITS.mockExamPassPercent, bankSize },
    removed: clean.removed,
    stats: {
      segments: input.segments.length,
      pagesKept: clean.pagesKept,
      pagesRemoved: clean.pagesRemoved,
      linesRemoved: clean.linesRemoved,
      modules: modules.length,
      sections: count((module) => module.sections),
      keyPoints: count((module) => [...module.keyPoints, ...module.sections.flatMap((section) => section.keyPoints)]),
      terms: count((module) => module.keyTerms),
      flashcards: count((module) => module.flashcards),
      questions: bankSize,
      quickChecks: modules.reduce((sum, module) => sum + module.sections.filter((section) => section.quickCheckId).length, 0),
      practiceTests: count((module) => module.practiceTests),
      rejected,
    },
  };
}

/**
 * 1.1.0 (AP-STUDY-05): text-only chapter title pages, slide titles, closing back matter, paragraph-safe line removal,
 * stricter key terms (names, labels, generic words, imperative headings, back-references, evaluations), reverse
 * definitions, same-kind distractors, and recap- and definition-first key points.
 * 1.2.0 (AP-STUDY-06): acronyms checked by initials, more definition shapes (also known as, meaning, which is a, a
 * technique known as X, refer to X as Y), short "a <noun> of …" definitions, guarded reverse definitions, fewer false
 * terms (titles of works, "X and Y", superlative judgements), transition lines out of key points, and wrapped slide
 * titles, single-word lines, diagram labels and line-wrap hyphens.
 * 1.3.0 (AP-STUDY-07B): a definition taken from before "called/known as X" drops a leading transition and first-person
 * phrasing (and the term goes when nothing defining is left); "X, which is a Y" names X's last noun phrase; "The reason
 * why …" never defines; "Let's …" lines are transitions; a proper noun the module mentions only once (a show or a game
 * in an anecdote) is neither a key term nor a key point.
 * 1.4.0 (AP-REBUILD-01 C1): bookmarks that only number a slide or page are ignored (with few real ones left, the
 * headings give the structure), and many tiny modules of one document are merged. Stored packs keep the version they
 * were built with until staff rebuild them.
 * 1.5.0 (AP-REBUILD-01 C1, after a test with real module PDFs): titles wrapped over several lines are joined and a piece
 * of a title is never a title; chapter labels above the pages and sections that hold nothing else are dropped; letters
 * lost with a ligature are repaired where that is certain; terms students never see are not asked about; the course's
 * other modules give wrong answers when a document has few terms; at most a third of a practice test is about acronyms.
 * 1.6.0 (AP-REBUILD-01 C1, after a live student test): headers and footers that change with the page number, or belong to
 * a document of a few pages, are found too; the tables of a PDF are tables, or one line per printed row.
 * 1.7.0 (AP-REBUILD-01B): a PDF is read by the PDF reader (columns in order, tables, scanned pages), and its paragraphs,
 * lists and tables are used as they are. A module's first section always has a title, and "Name: definition" lists of any
 * length give key terms.
 */
export const rulesV1Generator: StudyPackGenerator = { id: 'rules-v1', version: '1.7.0', build };

export type StudyPackFailureCode = 'no_text' | 'no_content' | 'too_large';
export class StudyPackBuildError extends Error {
  constructor(
    readonly code: StudyPackFailureCode,
    message: string,
  ) {
    super(message);
  }
}

export const FAILURE_MESSAGES: Record<StudyPackFailureCode, string> = {
  no_text: 'The document has no selectable text, so no study pack can be built.',
  no_content: 'No readable content was left after removing headers, contents pages and other noise.',
  too_large: `The study pack would be larger than ${PACK_LIMITS.maxBytes / 1024 / 1024} MB.`,
};

/** Builds a pack and checks the size cap; the JSON is what gets stored (byte-identical for the same input). */
export function buildStudyPack(input: StudyPackInput, generator: StudyPackGenerator = rulesV1Generator): { pack: StudyPack; json: string; bytes: number; sha256: string } {
  if (!input.segments.length || !input.segments.some((segment) => wordCount(segment.text) > 0)) throw new StudyPackBuildError('no_text', FAILURE_MESSAGES.no_text);
  const pack = generator.build(input);
  if (!pack.modules.length) throw new StudyPackBuildError('no_content', FAILURE_MESSAGES.no_content);
  const json = JSON.stringify(pack);
  const bytes = Buffer.byteLength(json);
  if (bytes > PACK_LIMITS.maxBytes) throw new StudyPackBuildError('too_large', FAILURE_MESSAGES.too_large);
  return { pack, json, bytes, sha256: createHash('sha256').update(json).digest('hex') };
}
