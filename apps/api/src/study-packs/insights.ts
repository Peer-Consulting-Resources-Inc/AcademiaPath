/**
 * AP-STUDY-04 study pack summaries, pure functions: a reader's own summary of a pack (home and course home), the course
 * team's insights per module (aggregates only, never a student's name), and the flashcards a reader missed in a practice
 * test or mock exam ("My mistakes"). Everything is computed from stored progress, attempts and card states.
 */
import { moduleState, type ModuleState } from './practice.js';
import type { practiceIndex } from './views.js';

type Index = ReturnType<typeof practiceIndex>;

export type ModuleSummary = {
  id: string;
  number: number;
  title: string;
  readingMinutes: number;
  state: ModuleState;
  readCount: number;
  sectionCount: number;
  bestPracticePercent: number | null;
  /** AP-REBUILD-01 C1: what is left to read, the next section and how many questions can be practised. */
  remainingMinutes: number;
  nextSection: { id: string; title: string | null } | null;
  questionCount: number;
  /** How many of them one practice asks. */
  practiceQuestionCount: number;
};

/**
 * A reader's summary of one pack: module states, overall counts, flashcards due now and where to continue (the last
 * section opened, else the first unread section of the first module not yet mastered).
 */
export function readerSummary(
  index: Index,
  input: { read: Set<string>; lastSectionId: string | null; best: Map<string, number>; cardDue: Map<string, Date>; now: Date },
) {
  const modules: ModuleSummary[] = index.modules.map((module) => {
    const best = input.best.get(module.id) ?? null;
    const unread = module.outline.filter((section) => !input.read.has(section.id));
    // Where the reader left off, while that section is not marked read; else the first unread section.
    const next = unread.find((section) => section.id === input.lastSectionId) ?? unread[0];
    return {
      id: module.id,
      number: module.number,
      title: module.title,
      readingMinutes: module.readingMinutes,
      state: moduleState(module.sections, input.read, best),
      readCount: module.sections.filter((id) => input.read.has(id)).length,
      sectionCount: module.sections.length,
      bestPracticePercent: best,
      // Each section's minutes are rounded up, so their sum can exceed the module's.
      remainingMinutes: Math.min(module.readingMinutes, unread.reduce((sum, section) => sum + section.readingMinutes, 0)),
      nextSection: next ? { id: next.id, title: next.title } : null,
      questionCount: module.questionCount,
      practiceQuestionCount: module.practiceQuestionCount,
    };
  });
  const cards = [...index.cards.keys()];
  const dueCards = cards.filter((id) => {
    const due = input.cardDue.get(id);
    return !due || due.getTime() <= input.now.getTime();
  }).length;
  const reviewed = cards.some((id) => input.cardDue.has(id));
  const owner = (sectionId: string) => index.modules.find((module) => module.sections.includes(sectionId));
  let resume: { moduleId: string; sectionId: string } | null = null;
  const last = input.lastSectionId ? owner(input.lastSectionId) : undefined;
  if (last && input.lastSectionId) resume = { moduleId: last.id, sectionId: input.lastSectionId };
  else {
    const target = index.modules.find((module, position) => modules[position]!.state !== 'mastered' && module.sections.length) ?? index.modules.find((module) => module.sections.length);
    if (target) resume = { moduleId: target.id, sectionId: target.sections.find((id) => !input.read.has(id)) ?? target.sections[0]! };
  }
  return {
    moduleCount: modules.length,
    masteredCount: modules.filter((module) => module.state === 'mastered').length,
    sectionCount: modules.reduce((sum, module) => sum + module.sectionCount, 0),
    readCount: modules.reduce((sum, module) => sum + module.readCount, 0),
    cardCount: cards.length,
    dueCards,
    started: input.read.size > 0 || input.best.size > 0 || reviewed || input.lastSectionId !== null,
    continue: resume,
    modules,
  };
}

/** An answered question of a finished attempt, or of a practice-mode attempt (whose answers are final once given). */
export type AnsweredQuestion = { questionId: string; choice: number; at: Date };

/**
 * "My mistakes" from practice: a flashcard whose term was last answered wrong in a practice test or mock exam, unless the
 * card was marked as known after that answer. Answers of one attempt share its time: a wrong one among them wins.
 */
export function practiceMistakeCards(index: Index, answers: AnsweredQuestion[], reviewed: Map<string, { reviewedAt: Date; lastResult: 'known' | 'unknown' }>): string[] {
  const latest = new Map<string, { wrong: boolean; at: Date }>();
  for (const answer of answers) {
    const entry = index.questions.get(answer.questionId);
    if (!entry) continue;
    const termId = entry.question.termId;
    // AP-STUDY-07B: a team question is about no key term, so it has no flashcard to review.
    if (!termId) continue;
    const previous = latest.get(termId);
    if (previous && (previous.at.getTime() > answer.at.getTime() || (previous.at.getTime() === answer.at.getTime() && previous.wrong))) continue;
    latest.set(termId, { wrong: answer.choice !== entry.question.correct, at: answer.at });
  }
  return [...index.cardTerms]
    .filter(([cardId, termId]) => {
      const missed = latest.get(termId);
      if (!missed?.wrong) return false;
      const state = reviewed.get(cardId);
      return !state || state.lastResult === 'unknown' || state.reviewedAt.getTime() < missed.at.getTime();
    })
    .map(([cardId]) => cardId);
}

export type InsightAttempt = {
  userId: string;
  kind: 'practice' | 'mock';
  mode: 'exam' | 'practice';
  moduleId: string | null;
  percent: number | null;
  finished: boolean;
  answers: Record<string, { choice: number | null }>;
};

/** How many of the most-missed questions each module lists. */
export const MOST_MISSED = 5;

/**
 * The course team's insights per module, from the course's active students only: how many started it (read a section,
 * reviewed a card or answered one of its questions) and mastered it, their average best practice score, and the most
 * missed questions with how often each option was chosen. Answers count once they are final: in a finished attempt, or
 * as soon as they are given in a practice-mode attempt.
 */
export function moduleInsights(
  index: Index,
  input: {
    students: Set<string>;
    progress: Array<{ userId: string; readSections: string[] }>;
    attempts: InsightAttempt[];
    cards: Array<{ userId: string; cardId: string }>;
  },
) {
  const isStudent = (userId: string) => input.students.has(userId);
  const read = new Map<string, Set<string>>();
  for (const row of input.progress) if (isStudent(row.userId)) read.set(row.userId, new Set(row.readSections));
  const started = new Map<string, Set<string>>(index.modules.map((module) => [module.id, new Set<string>()]));
  const best = new Map<string, Map<string, number>>(index.modules.map((module) => [module.id, new Map<string, number>()]));
  const tallies = new Map<string, { answered: number; wrong: number; optionCounts: [number, number, number, number] }>();

  for (const module of index.modules) {
    for (const [userId, sections] of read) if (module.sections.some((id) => sections.has(id))) started.get(module.id)!.add(userId);
  }
  for (const row of input.cards) {
    const moduleId = index.cards.get(row.cardId);
    if (moduleId && isStudent(row.userId)) started.get(moduleId)!.add(row.userId);
  }
  for (const attempt of input.attempts) {
    if (!isStudent(attempt.userId)) continue;
    if (attempt.kind === 'practice' && attempt.finished && attempt.moduleId && attempt.percent !== null && best.has(attempt.moduleId)) {
      const scores = best.get(attempt.moduleId)!;
      scores.set(attempt.userId, Math.max(scores.get(attempt.userId) ?? 0, attempt.percent));
    }
    const final = attempt.finished || attempt.mode === 'practice';
    for (const [questionId, answer] of Object.entries(attempt.answers)) {
      const entry = index.questions.get(questionId);
      if (!entry || answer.choice === null || answer.choice < 0 || answer.choice > 3) continue;
      // AP-STUDY-07B: mock-exam bank questions (pseudo-module "exam") count for no module.
      started.get(entry.moduleId)?.add(attempt.userId);
      if (!final) continue;
      const tally = tallies.get(questionId) ?? { answered: 0, wrong: 0, optionCounts: [0, 0, 0, 0] };
      tally.answered += 1;
      tally.optionCounts[answer.choice] = (tally.optionCounts[answer.choice] ?? 0) + 1;
      if (answer.choice !== entry.question.correct) tally.wrong += 1;
      tallies.set(questionId, tally);
    }
  }

  return {
    studentCount: input.students.size,
    modules: index.modules.map((module) => {
      const scores = [...best.get(module.id)!.values()];
      const mastered = [...input.students].filter((userId) => moduleState(module.sections, read.get(userId) ?? new Set(), best.get(module.id)!.get(userId) ?? null) === 'mastered').length;
      const missed = [...index.questions]
        .filter(([, entry]) => entry.moduleId === module.id)
        .map(([questionId, entry]) => ({ questionId, question: entry.question, tally: tallies.get(questionId) }))
        .filter((item): item is typeof item & { tally: NonNullable<typeof item.tally> } => !!item.tally && item.tally.wrong > 0)
        .sort((a, b) => b.tally.wrong - a.tally.wrong || b.tally.wrong / b.tally.answered - a.tally.wrong / a.tally.answered || a.questionId.localeCompare(b.questionId))
        .slice(0, MOST_MISSED);
      return {
        moduleId: module.id,
        number: module.number,
        title: module.title,
        started: started.get(module.id)!.size,
        mastered,
        averageBestPracticePercent: scores.length ? Math.round(scores.reduce((sum, value) => sum + value, 0) / scores.length) : null,
        practiced: scores.length,
        mostMissed: missed.map(({ questionId, question, tally }) => ({
          questionId,
          kind: question.kind,
          prompt: question.prompt,
          options: [...question.options],
          correctIndex: question.correct,
          answered: tally.answered,
          wrong: tally.wrong,
          optionCounts: [...tally.optionCounts],
        })),
      };
    }),
  };
}
