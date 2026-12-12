/**
 * AP-STUDY-01 study pack JSON (schema version 1). Generator-neutral: rules-v1 builds it today, and a model-backed
 * generator could fill the same shape later without schema or UI changes. Every sentence a student reads is copied from
 * the document (cleaned for whitespace, hyphenation and bullets, never paraphrased) and keeps its source; only interface
 * wording (labels and question frames) is ours, and it is not stored here: questions store their `kind`, and the UI
 * renders the frame ("Which term matches this definition?") in the reader's language.
 */
import type { DocumentFormat, DocumentSegment, DocumentStructure } from '../db/schema/index.js';

export const STUDY_PACK_SCHEMA_VERSION = 1;
export type PackLanguage = 'en' | 'es';

/** Where an item comes from: the page (PDF), slide (PPTX) or paragraph (DOCX) of the document. */
export type SourceRef = { segmentIndex: number; label: string; page: number | null };

/** Staff edits: excluded items are hidden from students; rewritten items show "edited by the course team". */
export type Reviewable = { excluded: boolean; edited: boolean };

export type TextItem = Reviewable & { id: string; text: string; source: SourceRef };

export type Block =
  | { id: string; kind: 'paragraph'; text: string; source: SourceRef }
  /** A lower-level heading of the document inside a section. */
  | { id: string; kind: 'heading'; text: string; source: SourceRef }
  | { id: string; kind: 'bullets'; items: string[]; source: SourceRef }
  /** "Term: description" lists of 2–6 items, shown as expandable cards. */
  | { id: string; kind: 'cards'; items: Array<{ title: string; text: string }>; source: SourceRef }
  /** Numbered steps, shown as a stepper. */
  | { id: string; kind: 'steps'; items: string[]; source: SourceRef }
  /** "A vs B": side-by-side cards. */
  | { id: string; kind: 'comparison'; items: Array<{ title: string; text: string }>; source: SourceRef }
  | { id: string; kind: 'table'; header: string[]; rows: string[][]; source: SourceRef };

/** A reading card: consecutive blocks of one section, at most 120 words unless one paragraph is longer. */
export type ReadingCard = { id: string; words: number; blocks: Block[] };

export type Section = Reviewable & {
  id: string;
  /** The document's own heading; null when the module's text starts before its first section heading. */
  title: string | null;
  source: SourceRef;
  readingMinutes: number;
  keyPoints: TextItem[];
  cards: ReadingCard[];
  /** The MCQ of this section's quick check (an id in the module's `questions`), or null. */
  quickCheckId: string | null;
};

export type KeyTerm = Reviewable & {
  id: string;
  term: string;
  definition: string;
  /** The full sentence the definition was taken from. */
  quote: string;
  source: SourceRef;
  sectionId: string;
  example: { text: string; source: SourceRef } | null;
  /** From a glossary section ("Term: definition") rather than running text. */
  glossary: boolean;
};

export type FlashcardKind = 'term' | 'definition' | 'cloze' | 'example';
export type Flashcard = Reviewable & { id: string; kind: FlashcardKind; termId: string; front: string; back: string; source: SourceRef };

export type QuestionKind = 'term_for_definition' | 'definition_for_term' | 'cloze';
/** One option's explanation: the correct one quotes its source; a wrong one gives that option's own definition. */
export type OptionExplanation = { term: string | null; quote: string; source: SourceRef };
export type Question = Reviewable & {
  id: string;
  kind: QuestionKind;
  /** The quoted text the question asks about (a definition, a term, or a sentence with "_____"). */
  prompt: string;
  options: [string, string, string, string];
  correct: 0 | 1 | 2 | 3;
  explanations: [OptionExplanation, OptionExplanation, OptionExplanation, OptionExplanation];
  termId: string;
  sectionId: string;
  source: SourceRef;
};

export type PracticeTest = { id: string; questionIds: string[] };

export type ModuleFlag = 'few_questions' | 'no_terms' | 'one_practice_test' | 'no_practice_test';

export type Module = Reviewable & {
  id: string;
  number: number;
  title: string;
  source: SourceRef;
  readingMinutes: number;
  keyTakeaway: TextItem | null;
  keyPoints: TextItem[];
  sections: Section[];
  keyTerms: KeyTerm[];
  flashcards: Flashcard[];
  questions: Question[];
  practiceTests: PracticeTest[];
  /** Question ids available to the mock exam (every non-excluded question of the module). */
  bankIds: string[];
  /** Shown to staff: the module could not yield enough good material. */
  flags: ModuleFlag[];
};

export type RemovalReason =
  | 'header_footer'
  | 'page_number'
  | 'toc'
  | 'front_matter'
  | 'back_matter'
  | 'contact'
  | 'legal'
  | 'marketing';
/**
 * A removed page (restorable by staff) or removed lines (listed with their reason). Repeated headers, footers and page
 * numbers are listed once per distinct line, with `count` occurrences and the first one's source.
 */
export type Removal = { scope: 'page' | 'line'; reason: RemovalReason; source: SourceRef; sample: string; count: number };

export type QualityGate =
  | 'too_few_distractors'
  | 'answer_in_prompt'
  | 'distractor_in_prompt'
  | 'duplicate_option'
  | 'negative_wording'
  | 'length_mismatch'
  | 'duplicate_question';
export type PackStats = {
  segments: number;
  pagesKept: number;
  pagesRemoved: number;
  linesRemoved: number;
  modules: number;
  sections: number;
  keyPoints: number;
  terms: number;
  flashcards: number;
  questions: number;
  quickChecks: number;
  practiceTests: number;
  rejected: Record<QualityGate, number>;
};

export type MockExamConfig = { questionCount: number; timeLimitMinutes: number; passPercent: number; bankSize: number };

export type StudyPack = {
  schemaVersion: typeof STUDY_PACK_SCHEMA_VERSION;
  generator: string;
  generatorVersion: string;
  language: PackLanguage;
  /** How the modules were found. */
  structureSource: 'outline' | 'headings' | 'single';
  modules: Module[];
  mockExam: MockExamConfig;
  removed: Removal[];
  stats: PackStats;
};

export type StudyPackInput = {
  /** The document's own name (its file name without the extension): the title of a single-module pack. */
  title: string;
  segments: DocumentSegment[];
  format: DocumentFormat;
  structure: DocumentStructure | null;
  /** Pages (segment labels "Page N" or slide numbers) staff restored: never removed by the cleaning rules. */
  restoredPages: number[];
  /** A stable seed (the document's SHA-256): the same file and generator version give byte-identical JSON. */
  seed: string;
};

/**
 * The generator boundary (like documents/summary.ts and tutor/provider.ts): rules-v1 is the only implementation. A
 * model-backed generator would implement the same interface and fill the same schema; it is not implemented.
 */
export interface StudyPackGenerator {
  readonly id: string;
  readonly version: string;
  build(input: StudyPackInput): StudyPack;
}

/** Hard bounds of one pack. */
export const PACK_LIMITS = {
  maxModules: 20,
  maxSectionsPerModule: 15,
  cardWords: 120,
  maxFlashcardsPerModule: 30,
  practiceQuestions: 10,
  minPracticeQuestions: 5,
  moduleKeyPoints: [5, 8] as const,
  sectionKeyPoints: [2, 4] as const,
  termWords: [1, 6] as const,
  definitionWords: [6, 40] as const,
  mockExamMax: 40,
  mockExamMinutes: 60,
  mockExamPassPercent: 65,
  /** JSON size of one pack. */
  maxBytes: 2 * 1024 * 1024,
} as const;
