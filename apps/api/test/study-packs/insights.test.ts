/**
 * AP-STUDY-04 summary rules without a database: a reader's own pack summary (states, due cards, where to continue),
 * "My mistakes" from practice answers, and the course team's insights per module. Synthetic data only.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { moduleInsights, practiceMistakeCards, readerSummary, type InsightAttempt } from '../../src/study-packs/insights.js';
import type { Question } from '../../src/study-packs/types.js';
import type { practiceIndex } from '../../src/study-packs/views.js';

type Index = ReturnType<typeof practiceIndex>;
const NOW = new Date('2026-03-02T10:00:00Z');
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const question = (id: string, termId: string, correct: 0 | 1 | 2 | 3 = 0): Question =>
  ({ id, kind: 'term_for_definition', prompt: `prompt ${id}`, options: ['a', 'b', 'c', 'd'], correct, explanations: [] as unknown as Question['explanations'], termId, sectionId: 's', source: { segmentIndex: 0, label: 'Page 1', page: 1 }, excluded: false, edited: false }) as Question;

/** Two modules: m1 (2 sections, terms t1–t3, questions q1–q6) and m2 (1 section, term t4, question q7). */
function index(): Index {
  const questions = new Map<string, { question: Question; moduleId: string }>();
  ['t1', 't2', 't3', 't1', 't2', 't3'].forEach((term, position) => questions.set(`m1-q${position + 1}`, { question: question(`m1-q${position + 1}`, term, (position % 4) as 0 | 1 | 2 | 3), moduleId: 'm1' }));
  questions.set('m2-q1', { question: question('m2-q1', 't4', 2), moduleId: 'm2' });
  return {
    questions,
    tests: new Map(),
    cards: new Map([
      ['m1-fc1', 'm1'],
      ['m1-fc2', 'm1'],
      ['m1-fc3', 'm1'],
      ['m2-fc1', 'm2'],
    ]),
    cardTerms: new Map([
      ['m1-fc1', 't1'],
      ['m1-fc2', 't2'],
      ['m1-fc3', 't3'],
      ['m2-fc1', 't4'],
    ]),
    modules: [
      { id: 'm1', number: 1, title: 'One', readingMinutes: 5, sections: ['m1s1', 'm1s2'], outline: [{ id: 'm1s1', title: 'First', readingMinutes: 2 }, { id: 'm1s2', title: null, readingMinutes: 3 }], questionCount: 6, practiceQuestionCount: 6 },
      { id: 'm2', number: 2, title: 'Two', readingMinutes: 3, sections: ['m2s1'], outline: [{ id: 'm2s1', title: 'Third', readingMinutes: 3 }], questionCount: 1, practiceQuestionCount: 1 },
    ],
  };
}

describe('reader summary', () => {
  it('starts at the first section with every card due', () => {
    const summary = readerSummary(index(), { read: new Set(), lastSectionId: null, best: new Map(), cardDue: new Map(), now: NOW });
    assert.deepEqual(
      [summary.moduleCount, summary.masteredCount, summary.sectionCount, summary.readCount, summary.cardCount, summary.dueCards, summary.started],
      [2, 0, 3, 0, 4, 4, false],
    );
    assert.deepEqual(summary.continue, { moduleId: 'm1', sectionId: 'm1s1' });
    assert.deepEqual(summary.modules.map((module) => module.state), ['not_started', 'not_started']);
  });

  it('continues at the last section opened; cards due later are not due', () => {
    const summary = readerSummary(index(), { read: new Set(['m1s1']), lastSectionId: 'm1s2', best: new Map(), cardDue: new Map([['m1-fc1', at(60)], ['m1-fc2', at(-1)]]), now: NOW });
    assert.deepEqual(summary.continue, { moduleId: 'm1', sectionId: 'm1s2' });
    assert.deepEqual([summary.dueCards, summary.started, summary.modules[0]!.state], [3, true, 'reading']);
  });

  it('without a last section, continues at the first unread section of the first module not mastered', () => {
    const summary = readerSummary(index(), { read: new Set(['m1s1', 'm1s2']), lastSectionId: null, best: new Map([['m1', 90]]), cardDue: new Map(), now: NOW });
    assert.deepEqual([summary.masteredCount, summary.modules[0]!.state, summary.modules[0]!.bestPracticePercent], [1, 'mastered', 90]);
    assert.deepEqual(summary.continue, { moduleId: 'm2', sectionId: 'm2s1' });
  });
});

describe('My mistakes from practice answers', () => {
  it('holds cards whose term was last answered wrong, until marked as known after that answer', () => {
    const ix = index();
    // q1 (t1, correct A) wrong; q2 (t2, correct B) wrong, then q5 (t2, correct A) right later; q3 (t3, correct C) wrong.
    const answers = [
      { questionId: 'm1-q1', choice: 3, at: at(1) },
      { questionId: 'm1-q2', choice: 0, at: at(1) },
      { questionId: 'm1-q5', choice: 0, at: at(5) },
      { questionId: 'm1-q3', choice: 0, at: at(2) },
      { questionId: 'unknown', choice: 0, at: at(9) },
    ];
    assert.deepEqual(practiceMistakeCards(ix, answers, new Map()), ['m1-fc1', 'm1-fc3']);
    // Known after the wrong answer removes it; known before it, or "Again" since, keeps it.
    const reviewed = new Map([
      ['m1-fc1', { reviewedAt: at(3), lastResult: 'known' as const }],
      ['m1-fc3', { reviewedAt: at(1), lastResult: 'known' as const }],
    ]);
    assert.deepEqual(practiceMistakeCards(ix, answers, reviewed), ['m1-fc3']);
    reviewed.set('m1-fc1', { reviewedAt: at(3), lastResult: 'unknown' as never });
    assert.deepEqual(practiceMistakeCards(ix, answers, reviewed), ['m1-fc1', 'm1-fc3']);
  });

  it('in one attempt (one time), a wrong answer about a term wins over a right one, in any order', () => {
    const right = { questionId: 'm1-q4', choice: 3, at: at(1) }; // t1, correct D
    const wrong = { questionId: 'm1-q1', choice: 2, at: at(1) }; // t1, correct A
    assert.deepEqual(practiceMistakeCards(index(), [wrong, right], new Map()), ['m1-fc1']);
    assert.deepEqual(practiceMistakeCards(index(), [right, wrong], new Map()), ['m1-fc1']);
  });
});

describe('insights per module', () => {
  const attempt = (userId: string, answers: Record<string, number | null>, extra: Partial<InsightAttempt> = {}): InsightAttempt => ({
    userId,
    kind: 'practice',
    mode: 'practice',
    moduleId: 'm1',
    percent: null,
    finished: true,
    answers: Object.fromEntries(Object.entries(answers).map(([id, choice]) => [id, { choice }])),
    ...extra,
  });

  it('counts students only, with started, mastered, average best and the most-missed questions', () => {
    const result = moduleInsights(index(), {
      students: new Set(['a', 'b', 'c']),
      progress: [
        { userId: 'a', readSections: ['m1s1', 'm1s2'] },
        { userId: 'staff', readSections: ['m1s1', 'm2s1'] },
      ],
      attempts: [
        attempt('a', { 'm1-q1': 0, 'm1-q2': 0 }, { percent: 90 }),
        attempt('b', { 'm1-q1': 3, 'm1-q2': 0 }, { percent: 50 }),
        // Unfinished exam: starts the module (m2) but its answers are not final.
        attempt('c', { 'm2-q1': 0 }, { kind: 'mock', mode: 'exam', moduleId: null, finished: false }),
        // Staff answers never count.
        attempt('staff', { 'm1-q1': 2 }, { percent: 0 }),
      ],
      cards: [
        { userId: 'c', cardId: 'm1-fc1' },
        { userId: 'staff', cardId: 'm2-fc1' },
      ],
    });
    assert.equal(result.studentCount, 3);
    const [m1, m2] = result.modules;
    assert.deepEqual([m1!.started, m1!.mastered, m1!.practiced, m1!.averageBestPracticePercent], [3, 1, 2, 70]);
    assert.deepEqual(
      m1!.mostMissed.map((missed) => [missed.questionId, missed.answered, missed.wrong, missed.optionCounts]),
      [
        ['m1-q2', 2, 2, [2, 0, 0, 0]],
        ['m1-q1', 2, 1, [1, 0, 0, 1]],
      ],
    );
    assert.deepEqual([m2!.started, m2!.mastered, m2!.averageBestPracticePercent, m2!.mostMissed], [1, 0, null, []]);
  });

  it('lists at most five most-missed questions, most wrong answers first', () => {
    const answers = { 'm1-q1': 1, 'm1-q2': 0, 'm1-q3': 0, 'm1-q4': 0, 'm1-q5': 0, 'm1-q6': 0 };
    const result = moduleInsights(index(), {
      students: new Set(['a', 'b']),
      progress: [],
      attempts: [attempt('a', answers), attempt('b', { ...answers, 'm1-q1': 0 })],
      cards: [],
    });
    const missed = result.modules[0]!.mostMissed;
    assert.equal(missed.length, 5);
    assert.ok(missed.every((entry, position) => position === 0 || missed[position - 1]!.wrong >= entry.wrong));
  });
});
