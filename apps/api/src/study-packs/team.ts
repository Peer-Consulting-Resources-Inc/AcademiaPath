/**
 * AP-STUDY-07B items the course team adds to a draft study pack: key terms (each with its flashcards) and
 * multiple-choice questions, written in the editor or imported from Aiken/CSV text. They carry `origin: 'team'` ("added
 * by the course team"), are never filtered by the gates that check generated questions, and count towards practice
 * tests (a module with 5 or more questions gets one). A rebuild keeps them: each goes to the module with the same number,
 * else the same title, else to `unplaced`, from where staff move it. Pure: every function returns a new pack.
 */
import type { ImportError, ImportedQuestion } from '../quizzes/question-import.js';
import { practiceSizes } from './generator.js';
import { balanceAcronyms } from './practice.js';
import { fold } from './text.js';
import { PACK_LIMITS, type Flashcard, type KeyTerm, type Module, type ModuleFlag, type OptionExplanation, type Question, type SourceRef, type StudyPack, type UnplacedItem } from './types.js';

export const TEAM_LIMITS = { term: 120, definition: 1000, prompt: 2000, option: 500, explanation: 1000 } as const;
/** The mock-exam bank as a target (questions only). */
export const EXAM_TARGET = 'exam';

export class TeamItemError extends Error {}

const clean = (value: string, field: string, max: number) => {
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) throw new TeamItemError(`The ${field} cannot be empty.`);
  if (text.length > max) throw new TeamItemError(`The ${field} can have at most ${max} characters.`);
  return text;
};

/** Every id in the pack, to number new team items without ever reusing one. */
function nextNumber(pack: StudyPack, kind: 'term' | 'card' | 'q'): number {
  const ids: string[] = [];
  for (const module of pack.modules) ids.push(...module.keyTerms.map((item) => item.id), ...module.flashcards.map((item) => item.id), ...module.questions.map((item) => item.id));
  ids.push(...(pack.examBank ?? []).map((item) => item.id));
  for (const item of pack.unplaced ?? []) ids.push(item.id, ...(item.kind === 'term' ? item.flashcards.map((card) => card.id) : []));
  const prefix = `team-${kind}-`;
  return ids.reduce((max, id) => (id.startsWith(prefix) ? Math.max(max, Number(id.slice(prefix.length)) || 0) : max), 0) + 1;
}

/** The section a team item belongs to: the last one starting at or before its page, else the module's first. */
function sectionFor(module: Module, source: SourceRef | null): string {
  const first = module.sections[0]?.id ?? `${module.id}s1`;
  if (!source?.page) return first;
  let found = first;
  for (const section of module.sections) if (section.source.page !== null && section.source.page <= source.page) found = section.id;
  return found;
}

const moduleOf = (pack: StudyPack, moduleId: string) => {
  const module = pack.modules.find((entry) => entry.id === moduleId);
  if (!module) throw new TeamItemError(`Unknown module "${moduleId}".`);
  return module;
};

/** Practice tests, the mock-exam bank and the flags of a module, from its visible questions (team questions first). */
function refreshModule(module: Module) {
  const termIds = new Set(module.keyTerms.filter((term) => !term.excluded).map((term) => term.id));
  const visible = module.questions.filter((question) => !question.excluded && (question.termId === null || termIds.has(question.termId)));
  const ordered = balanceAcronyms([...visible.filter((question) => question.origin === 'team'), ...visible.filter((question) => question.origin !== 'team')]);
  let offset = 0;
  module.practiceTests = practiceSizes(ordered.length).map((size, index) => {
    const test = { id: `${module.id}-pt${index + 1}`, questionIds: ordered.slice(offset, offset + size).map((question) => question.id) };
    offset += size;
    return test;
  });
  module.bankIds = visible.map((question) => question.id);
  const flags: ModuleFlag[] = [];
  if (!module.keyTerms.length) flags.push('no_terms');
  if (visible.length < PACK_LIMITS.practiceQuestions * 2) flags.push('few_questions');
  if (module.practiceTests.length === 1) flags.push('one_practice_test');
  if (!module.practiceTests.length) flags.push('no_practice_test');
  module.flags = flags;
}

/** Recomputes every module and the pack's counts; a mock exam that used every question keeps doing so. */
export function refreshPack(pack: StudyPack): StudyPack {
  const usedAll = pack.mockExam.questionCount >= pack.mockExam.bankSize;
  for (const module of pack.modules) refreshModule(module);
  const examBank = (pack.examBank ?? []).filter((question) => !question.excluded).length;
  const bankSize = pack.modules.reduce((sum, module) => sum + module.bankIds.length, 0) + examBank;
  pack.mockExam = { ...pack.mockExam, bankSize, questionCount: usedAll ? Math.min(PACK_LIMITS.mockExamMax, bankSize) : pack.mockExam.questionCount };
  const count = (pick: (module: Module) => unknown[]) => pack.modules.reduce((sum, module) => sum + pick(module).length, 0);
  pack.stats = {
    ...pack.stats,
    terms: count((module) => module.keyTerms),
    flashcards: count((module) => module.flashcards),
    questions: count((module) => module.questions) + (pack.examBank?.length ?? 0),
    practiceTests: count((module) => module.practiceTests),
  };
  return pack;
}

/** Adds a team key term to a module, with a term → definition and a definition → term flashcard. */
export function addTeamTerm(pack: StudyPack, input: { moduleId: string; term: string; definition: string; source: SourceRef | null }): { pack: StudyPack; id: string } {
  const next = structuredClone(pack);
  const module = moduleOf(next, input.moduleId);
  const term = clean(input.term, 'term', TEAM_LIMITS.term);
  const definition = clean(input.definition, 'definition', TEAM_LIMITS.definition);
  if (module.keyTerms.some((entry) => !entry.excluded && fold(entry.term) === fold(term))) throw new TeamItemError('This module already has this key term.');
  const id = `team-term-${nextNumber(next, 'term')}`;
  const card = nextNumber(next, 'card');
  const keyTerm: KeyTerm = { id, term, definition, quote: definition, source: input.source, sectionId: sectionFor(module, input.source), example: null, glossary: false, excluded: false, edited: false, origin: 'team' };
  const cards: Flashcard[] = [
    { id: `team-card-${card}`, kind: 'term', termId: id, front: term, back: definition, source: input.source, excluded: false, edited: false, origin: 'team' },
    { id: `team-card-${card + 1}`, kind: 'definition', termId: id, front: definition, back: term, source: input.source, excluded: false, edited: false, origin: 'team' },
  ];
  module.keyTerms.push(keyTerm);
  module.flashcards.push(...cards);
  return { pack: refreshPack(next), id };
}

type QuestionInput = { prompt: string; options: string[]; correct: number; explanations?: Array<string | null>; source: SourceRef | null };

function teamQuestion(input: QuestionInput, id: string, sectionId: string): Question {
  const prompt = clean(input.prompt, 'question', TEAM_LIMITS.prompt);
  if (input.options.length !== 4) throw new TeamItemError('A question has exactly four options.');
  const options = input.options.map((option) => clean(option, 'option', TEAM_LIMITS.option)) as [string, string, string, string];
  if (new Set(options.map(fold)).size !== 4) throw new TeamItemError('The four options must be different.');
  if (!Number.isInteger(input.correct) || input.correct < 0 || input.correct > 3) throw new TeamItemError('Choose the correct option.');
  const explanations = options.map((_, index): OptionExplanation => {
    const text = input.explanations?.[index]?.replace(/\s+/g, ' ').trim() ?? '';
    if (text.length > TEAM_LIMITS.explanation) throw new TeamItemError(`An explanation can have at most ${TEAM_LIMITS.explanation} characters.`);
    return { term: null, quote: text, source: input.source };
  }) as Question['explanations'];
  return { id, kind: 'custom', prompt, options, correct: input.correct as Question['correct'], explanations, termId: null, sectionId, source: input.source, excluded: false, edited: false, origin: 'team' };
}

/** The first section of the pack: where "see it in the reader" points for a mock-exam bank question. */
const packStart = (pack: StudyPack) => pack.modules[0]?.sections[0]?.id ?? 'm1s1';

/** Adds team questions to a module (its questions and practice tests) or to the mock-exam bank (`exam`). */
export function addTeamQuestions(pack: StudyPack, target: string, inputs: QuestionInput[]): { pack: StudyPack; ids: string[] } {
  const next = structuredClone(pack);
  const module = target === EXAM_TARGET ? null : moduleOf(next, target);
  let number = nextNumber(next, 'q');
  const ids: string[] = [];
  for (const input of inputs) {
    const id = `team-q-${number}`;
    number += 1;
    const question = teamQuestion(input, id, module ? sectionFor(module, input.source) : packStart(next));
    if (module) module.questions.push(question);
    else next.examBank = [...(next.examBank ?? []), question];
    ids.push(id);
  }
  return { pack: refreshPack(next), ids };
}

/**
 * AP-STUDY-07B: an imported question a study pack can hold: exactly four (different) options and one correct answer.
 * Only checked for questions the import rules accepted.
 */
export function packImportErrors(question: ImportedQuestion): ImportError[] {
  if (question.errors.length) return [];
  const errors: ImportError[] = [];
  const options = question.options;
  if (question.type === 'true_false' || options.length !== 4 || new Set(options.map((option) => fold(option.text))).size !== options.length) {
    errors.push({ line: question.line, code: 'NEEDS_FOUR_OPTIONS' });
  }
  if (question.type !== 'true_false' && options.filter((option) => option.isCorrect).length !== 1) errors.push({ line: question.line, code: 'NEEDS_ONE_ANSWER' });
  return errors;
}

/** The question an import adds (only for a question without errors). */
export const importedInput = (question: ImportedQuestion): QuestionInput => ({
  prompt: question.prompt,
  options: question.options.map((option) => option.text),
  correct: question.options.findIndex((option) => option.isCorrect),
  source: null,
});

/** Places a team term (and its flashcards) or question in a module, or a question in the mock-exam bank. */
function place(pack: StudyPack, item: UnplacedItem, target: string) {
  if (item.kind === 'term') {
    if (target === EXAM_TARGET) throw new TeamItemError('A key term goes to a module, not to the mock exam.');
    const module = moduleOf(pack, target);
    module.keyTerms.push({ ...item.term, sectionId: sectionFor(module, item.term.source) });
    module.flashcards.push(...item.flashcards);
  } else if (target === EXAM_TARGET) {
    pack.examBank = [...(pack.examBank ?? []), { ...item.question, sectionId: packStart(pack) }];
  } else {
    const module = moduleOf(pack, target);
    module.questions.push({ ...item.question, sectionId: sectionFor(module, item.question.source) });
  }
}

/** Moves an unplaced team item to a module (or a question to the mock-exam bank). */
export function moveUnplaced(pack: StudyPack, itemId: string, target: string): StudyPack {
  const next = structuredClone(pack);
  const item = (next.unplaced ?? []).find((entry) => entry.id === itemId);
  if (!item) throw new TeamItemError(`Unknown unplaced item "${itemId}".`);
  place(next, item, target);
  next.unplaced = (next.unplaced ?? []).filter((entry) => entry.id !== itemId);
  return refreshPack(next);
}

/**
 * Carries the team items of the previous revision into a freshly built pack: each module's team terms (with their
 * flashcards) and questions go to the new module with the same number, else the same title; otherwise they wait in
 * `unplaced`. The mock-exam bank and earlier unplaced items are kept as they were. Without team items the new pack is
 * returned unchanged.
 */
export function carryOverTeamItems(previous: StudyPack | null, built: StudyPack): StudyPack {
  if (!previous) return built;
  const moved = previous.modules.some((module) => module.keyTerms.some((term) => term.origin === 'team') || module.questions.some((question) => question.origin === 'team'));
  if (!moved && !previous.examBank?.length && !previous.unplaced?.length) return built;
  const next = structuredClone(built);
  const unplaced: UnplacedItem[] = [...(previous.unplaced ?? [])];
  for (const module of previous.modules) {
    const terms = module.keyTerms.filter((term) => term.origin === 'team');
    const questions = module.questions.filter((question) => question.origin === 'team');
    if (!terms.length && !questions.length) continue;
    const target = next.modules.find((entry) => entry.number === module.number) ?? next.modules.find((entry) => fold(entry.title) === fold(module.title));
    const from = { number: module.number, title: module.title };
    const items: UnplacedItem[] = [
      ...terms.map((term): UnplacedItem => ({ id: term.id, from, kind: 'term', term, flashcards: module.flashcards.filter((card) => card.termId === term.id) })),
      ...questions.map((question): UnplacedItem => ({ id: question.id, from, kind: 'question', question })),
    ];
    if (target) for (const item of items) place(next, item, target.id);
    else unplaced.push(...items);
  }
  if (previous.examBank?.length) next.examBank = [...previous.examBank];
  if (unplaced.length) next.unplaced = unplaced;
  return refreshPack(next);
}

/** Whether a pack holds anything the course team added (in modules, the mock-exam bank or unplaced). */
export const hasTeamItems = (pack: StudyPack) =>
  !!pack.examBank?.length || !!pack.unplaced?.length || pack.modules.some((module) => module.keyTerms.some((term) => term.origin === 'team') || module.questions.some((question) => question.origin === 'team'));
