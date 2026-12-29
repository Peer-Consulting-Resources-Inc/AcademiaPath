/**
 * AP-STUDY-03 practice rules, pure functions: Leitner boxes for flashcards, the mock exam's question selection, scoring
 * and module mastery. Practice and mock exams are ungraded: nothing here reaches the gradebook.
 */
import { termKind } from './content.js';
import type { Question } from './types.js';

/** Days until a card in box 1–5 is due again (box 1: at once). */
export const LEITNER_DAYS = [0, 1, 3, 7, 14] as const;
export const LEITNER_BOXES = LEITNER_DAYS.length;
/** A module is mastered when every section is read and a practice test score reaches this percentage. */
export const MASTERY_PERCENT = 80;
/** The mock exam's largest question count staff may set. */
export const MOCK_EXAM_MAX = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

export type CardState = { box: number; dueAt: Date; wrongCount: number; lastResult: 'known' | 'unknown'; reviewedAt: Date };

/** A card never reviewed counts as box 1. Knew it: one box up (at most 5). Not yet: back to box 1, due at once, counted as a mistake. */
export function reviewCard(current: Pick<CardState, 'box' | 'wrongCount'> | null, known: boolean, now: Date): CardState {
  const box = known ? Math.min(LEITNER_BOXES, (current?.box ?? 1) + 1) : 1;
  return {
    box,
    dueAt: new Date(now.getTime() + LEITNER_DAYS[box - 1]! * DAY_MS),
    wrongCount: (current?.wrongCount ?? 0) + (known ? 0 : 1),
    lastResult: known ? 'known' : 'unknown',
    reviewedAt: now,
  };
}

/** AP-REBUILD-01 C1: whether a question only asks what an acronym stands for (or which acronym it is). */
export function isAcronymQuestion(question: Pick<Question, 'kind' | 'prompt' | 'options' | 'correct'>): boolean {
  if (question.kind === 'custom') return false;
  return termKind(question.kind === 'definition_for_term' ? question.prompt : question.options[question.correct], null) === 'acronym';
}

/**
 * How many questions of each sort a test of up to `count` takes: at most a third about acronyms, while there are others
 * (two at least). The test is shorter when there are too few others.
 */
export function testShare(count: number, others: number, acronyms: number): { others: number; acronyms: number } {
  const most = others < 2 ? count : Math.min(Math.floor(count / 3), Math.floor(others / 2));
  const taken = Math.min(acronyms, most, Math.max(0, count - (others < 2 ? others : 0)));
  return { others: Math.min(others, count - taken), acronyms: taken };
}
const shareOf = (questions: readonly Question[], count: number) => {
  const acronyms = questions.filter(isAcronymQuestion).length;
  return testShare(count, questions.length - acronyms, acronyms);
};
/** How many questions a test of up to `count` has, drawn from `questions`. */
export function testSize(questions: readonly Question[], count: number): number {
  const share = shareOf(questions, count);
  return share.others + share.acronyms;
}

/** One of `few` after every two of `many`, the rest at the end. */
function spread<T>(many: readonly T[], few: readonly T[]): T[] {
  const rest = [...few];
  const out = many.flatMap((item, index) => (index % 2 === 1 && rest.length ? [item, rest.shift()!] : [item]));
  return [...out, ...rest];
}

/** `questions` in an order where any first ones keep the share of acronyms, the ones over it left out. */
export function balanceAcronyms(questions: readonly Question[]): Question[] {
  const others = questions.filter((question) => !isAcronymQuestion(question));
  const acronyms = questions.filter(isAcronymQuestion);
  return others.length < 2 ? [...questions] : spread(others, acronyms.slice(0, Math.floor(others.length / 2)));
}

const shuffled = <T>(items: readonly T[], random: () => number): T[] => {
  const out = [...items];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [out[index], out[other]] = [out[other]!, out[index]!];
  }
  return out;
};

type Asked = { question: Question; moduleId: string };
/** `count` questions: modules take turns, and within a module each term is asked once before any is asked again. */
function takeTurns(questions: readonly Asked[], count: number, random: () => number): string[] {
  // Per module: rounds of one question per term, terms in a random order.
  const queues = new Map<string, string[]>();
  for (const [moduleId, entries] of groupBy(questions, (entry) => entry.moduleId)) {
    const byTerm = [...groupBy(entries, (entry) => entry.question.termId ?? entry.question.id).values()].map((list) => shuffled(list.map((entry) => entry.question.id), random));
    const queue: string[] = [];
    for (let round = 0; byTerm.some((list) => list.length > round); round += 1) {
      for (const list of shuffled(byTerm, random)) if (list[round]) queue.push(list[round]!);
    }
    queues.set(moduleId, queue);
  }
  const picked: string[] = [];
  const order = shuffled([...queues.keys()], random);
  while (picked.length < count && order.some((id) => queues.get(id)!.length)) {
    for (const id of order) {
      const next = queues.get(id)!.shift();
      if (next && picked.length < count) picked.push(next);
    }
  }
  return picked;
}

/**
 * The mock exam's questions: modules take turns, and within a module each term is asked at most once before any term is
 * asked again, so the exam covers everything it draws on; at most a third are about acronyms (`testShare`). `random`
 * decides the order (a fresh draw per attempt).
 */
export function selectMockQuestions(questions: readonly Asked[], count: number, random: () => number): string[] {
  const share = shareOf(questions.map((entry) => entry.question), count);
  const others = questions.filter((entry) => !isAcronymQuestion(entry.question));
  const acronyms = questions.filter((entry) => isAcronymQuestion(entry.question));
  return shuffled([...takeTurns(others, share.others, random), ...takeTurns(acronyms, share.acronyms, random)], random);
}

/** AP-REBUILD-01 C1: questions asked in one practice of a module (fewer when the module has fewer). */
export const MODULE_PRACTICE_QUESTIONS = 10;
/** The test id stored with a practice of a whole module ("m1-practice"); a pack's own practice tests are "m2-pt1"… */
export const modulePracticeId = (moduleId: string) => `${moduleId}-practice`;

/**
 * The questions of a module's practice: those never answered first, then those last answered wrong, then the others. In
 * each group the course team's own questions come first and every key term is asked once before any is asked again; at
 * most a third are about acronyms. `last` tells whether the last answer was right.
 */
export function selectModuleQuestions(questions: readonly Question[], last: ReadonlyMap<string, boolean>, random: () => number, count = MODULE_PRACTICE_QUESTIONS): string[] {
  const pick = (pool: readonly Question[], wanted: number) => {
    const picked: string[] = [];
    for (const state of [undefined, false, true]) {
      for (const team of [true, false]) {
        const group = pool.filter((question) => last.get(question.id) === state && (question.origin === 'team') === team).map((question) => ({ question, moduleId: 'm' }));
        picked.push(...takeTurns(group, wanted - picked.length, random));
      }
    }
    return picked;
  };
  const share = shareOf(questions, count);
  return spread(pick(questions.filter((question) => !isAcronymQuestion(question)), share.others), pick(questions.filter(isAcronymQuestion), share.acronyms));
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const list = out.get(key(item)) ?? [];
    list.push(item);
    out.set(key(item), list);
  }
  return out;
}

export type AskedQuestion = { question: Question; moduleId: string; activityId: string };
/** Score of a finished attempt, and of each module it asked about: unanswered questions count as wrong. */
export function scoreAttempt(questionIds: string[], answers: Record<string, { choice: number | null }>, lookup: (id: string) => AskedQuestion | undefined) {
  const scored = questionIds.map((questionId) => {
    const entry = lookup(questionId);
    const choice = answers[questionId]?.choice ?? null;
    return { activityId: entry?.activityId ?? null, moduleId: entry?.moduleId ?? '', correct: !!entry && choice !== null && choice === entry.question.correct };
  });
  const correctCount = scored.filter((entry) => entry.correct).length;
  const total = questionIds.length;
  const modules = [...groupBy(scored, (entry) => `${entry.activityId} ${entry.moduleId}`).values()].map((list) => ({
    activityId: list[0]!.activityId,
    moduleId: list[0]!.moduleId,
    correct: list.filter((entry) => entry.correct).length,
    total: list.length,
  }));
  return { correctCount, total, percent: total ? Math.round((correctCount * 100) / total) : 0, modules };
}

export type ModuleState = 'not_started' | 'reading' | 'practising' | 'mastered';
/**
 * Not started: nothing read or practised. Reading: sections read, no practice test finished. Practising: a practice test
 * finished, not yet mastered. Mastered: every section read and a practice score of at least 80 %.
 */
export function moduleState(sections: string[], read: Set<string>, bestPercent: number | null): ModuleState {
  const readCount = sections.filter((id) => read.has(id)).length;
  if (readCount === sections.length && sections.length > 0 && bestPercent !== null && bestPercent >= MASTERY_PERCENT) return 'mastered';
  if (bestPercent !== null) return 'practising';
  return readCount ? 'reading' : 'not_started';
}
