/**
 * AP-STUDY-03 practice rules, pure functions: Leitner boxes for flashcards, the mock exam's question selection, scoring
 * and module mastery. Practice and mock exams are ungraded: nothing here reaches the gradebook.
 */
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

/**
 * The mock exam's questions: modules take turns, and within a module each term is asked at most once before any term is
 * asked again, so the exam covers the whole pack. `random` decides the order (a fresh draw per attempt).
 */
export function selectMockQuestions(questions: Array<{ question: Question; moduleId: string }>, count: number, random: () => number): string[] {
  const shuffle = <T>(items: T[]) => {
    const out = [...items];
    for (let index = out.length - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1));
      [out[index], out[other]] = [out[other]!, out[index]!];
    }
    return out;
  };
  // Per module: rounds of one question per term, terms in a random order.
  const queues = new Map<string, string[]>();
  for (const [moduleId, entries] of groupBy(questions, (entry) => entry.moduleId)) {
    const byTerm = [...groupBy(entries, (entry) => entry.question.termId ?? entry.question.id).values()].map((list) => shuffle(list.map((entry) => entry.question.id)));
    const queue: string[] = [];
    for (let round = 0; byTerm.some((list) => list.length > round); round += 1) {
      for (const list of shuffle(byTerm)) if (list[round]) queue.push(list[round]!);
    }
    queues.set(moduleId, queue);
  }
  const picked: string[] = [];
  const order = shuffle([...queues.keys()]);
  while (picked.length < count && order.some((id) => queues.get(id)!.length)) {
    for (const id of order) {
      const next = queues.get(id)!.shift();
      if (next && picked.length < count) picked.push(next);
    }
  }
  return shuffle(picked);
}

/** AP-REBUILD-01 C1: questions asked in one practice of a module (fewer when the module has fewer). */
export const MODULE_PRACTICE_QUESTIONS = 10;
/** The test id stored with a practice of a whole module ("m2-practice"); a pack's own practice tests are "m2-pt1"… */
export const modulePracticeId = (moduleId: string) => `${moduleId}-practice`;

/**
 * The questions of a module's practice: those never answered first, then those last answered wrong, then the others; in
 * each group every key term is asked once before any is asked again. `last` tells whether the last answer was right.
 */
export function selectModuleQuestions(questions: readonly Question[], last: ReadonlyMap<string, boolean>, random: () => number, count = MODULE_PRACTICE_QUESTIONS): string[] {
  const groups = [
    questions.filter((question) => !last.has(question.id)),
    questions.filter((question) => last.get(question.id) === false),
    questions.filter((question) => last.get(question.id) === true),
  ];
  const picked: string[] = [];
  for (const group of groups) {
    if (picked.length >= count) break;
    picked.push(...selectMockQuestions(group.map((question) => ({ question, moduleId: 'm' })), count - picked.length, random));
  }
  return picked;
}

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const list = out.get(key(item)) ?? [];
    list.push(item);
    out.set(key(item), list);
  }
  return out;
}

export type ScoredAnswer = { questionId: string; moduleId: string; correct: boolean };
/** Score of a finished attempt: unanswered questions count as wrong. */
export function scoreAttempt(questionIds: string[], answers: Record<string, { choice: number | null }>, lookup: (id: string) => { question: Question; moduleId: string } | undefined) {
  const scored: ScoredAnswer[] = questionIds.map((questionId) => {
    const entry = lookup(questionId);
    const choice = answers[questionId]?.choice ?? null;
    return { questionId, moduleId: entry?.moduleId ?? '', correct: !!entry && choice !== null && choice === entry.question.correct };
  });
  const correctCount = scored.filter((entry) => entry.correct).length;
  const total = questionIds.length;
  const modules = [...groupBy(scored, (entry) => entry.moduleId)].map(([moduleId, list]) => ({ moduleId, correct: list.filter((entry) => entry.correct).length, total: list.length }));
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
