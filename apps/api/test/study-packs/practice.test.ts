/**
 * AP-STUDY-03 practice rules without a database: Leitner boxes, the mock exam's question selection, scoring, module
 * mastery states and the staff setting of the mock exam's question count. Synthetic data only.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyEdits, StudyPackEditError } from '../../src/study-packs/edits.js';
import { balanceAcronyms, isAcronymQuestion, LEITNER_DAYS, MASTERY_PERCENT, moduleState, reviewCard, scoreAttempt, selectMockQuestions, selectModuleQuestions, testShare, testSize } from '../../src/study-packs/practice.js';
import { seeded } from '../../src/study-packs/text.js';
import type { Question, StudyPack } from '../../src/study-packs/types.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-03-02T10:00:00Z');
const question = (id: string, termId: string, correct: 0 | 1 | 2 | 3 = 0): Question =>
  ({ id, kind: 'term_for_definition', prompt: id, options: ['a', 'b', 'c', 'd'], correct, explanations: [] as unknown as Question['explanations'], termId, sectionId: 's', source: { segmentIndex: 0, label: 'Page 1', page: 1 }, excluded: false, edited: false }) as Question;

describe('Leitner boxes', () => {
  it('Knew it moves a card up one box (at most 5), due after 0, 1, 3, 7 or 14 days', () => {
    assert.deepEqual(LEITNER_DAYS, [0, 1, 3, 7, 14]);
    // A new card counts as box 1, so knowing it moves it to box 2, due tomorrow.
    let state = reviewCard(null, true, NOW);
    assert.deepEqual([state.box, state.dueAt.getTime() - NOW.getTime(), state.wrongCount, state.lastResult], [2, DAY, 0, 'known']);
    const boxes = [state.box];
    for (let index = 0; index < 6; index += 1) {
      state = reviewCard(state, true, NOW);
      boxes.push(state.box);
    }
    assert.deepEqual(boxes, [2, 3, 4, 5, 5, 5, 5]);
    assert.equal(reviewCard({ box: 1, wrongCount: 1 }, true, NOW).box, 2);
    assert.equal(state.dueAt.getTime() - NOW.getTime(), 14 * DAY);
    assert.equal(reviewCard({ box: 2, wrongCount: 0 }, true, NOW).dueAt.getTime() - NOW.getTime(), 3 * DAY);
  });

  it('Not yet sends a card back to box 1, due now, and counts a mistake', () => {
    const state = reviewCard({ box: 4, wrongCount: 2 }, false, NOW);
    assert.deepEqual([state.box, state.dueAt.getTime(), state.wrongCount, state.lastResult], [1, NOW.getTime(), 3, 'unknown']);
  });
});

describe('mock exam selection', () => {
  const bank = [
    ...['t1', 't1', 't1', 't2', 't2', 't3'].map((term, index) => ({ question: question(`m1-q${index + 1}`, `m1-${term}`), moduleId: 'm1' })),
    ...['t1', 't1', 't2', 't2'].map((term, index) => ({ question: question(`m2-q${index + 1}`, `m2-${term}`), moduleId: 'm2' })),
  ];

  it('takes the requested count of distinct questions from the bank', () => {
    const picked = selectMockQuestions(bank, 7, seeded('a', 'b'));
    assert.equal(picked.length, 7);
    assert.equal(new Set(picked).size, 7);
    assert.ok(picked.every((id) => bank.some((entry) => entry.question.id === id)));
    assert.equal(selectMockQuestions(bank, 50, seeded('a', 'b')).length, bank.length, 'never more than the bank');
  });

  it('lets modules take turns and asks every term once before repeating one', () => {
    const picked = selectMockQuestions(bank, 4, seeded('turns', 'x'));
    const modules = picked.map((id) => id.split('-')[0]);
    assert.deepEqual([modules.filter((m) => m === 'm1').length, modules.filter((m) => m === 'm2').length], [2, 2]);
    // Within a module, no term is asked twice before every term of that module was asked once.
    const terms = { m1: 3, m2: 2 };
    for (const seed of ['terms-a', 'terms-b', 'terms-c', 'terms-d']) {
      const picked = selectMockQuestions(bank, 6, seeded(seed, 'y')).map((id) => bank.find((entry) => entry.question.id === id)!);
      for (const module of ['m1', 'm2'] as const) {
        const own = picked.filter((entry) => entry.moduleId === module).map((entry) => entry.question.termId);
        assert.equal(new Set(own).size, Math.min(own.length, terms[module]), `${seed} ${module}: ${own.join(',')}`);
      }
    }
  });

  it('varies between attempts (a fresh draw each time)', () => {
    const first = selectMockQuestions(bank, 6, seeded('one', 'x'));
    const second = selectMockQuestions(bank, 6, seeded('two', 'x'));
    assert.notDeepEqual(first, second);
  });
});

describe('questions about acronyms (AP-REBUILD-01 C1)', () => {
  const acronym = (index: number) => ({ ...question(`a${index}`, `acr${index}`), kind: 'definition_for_term', prompt: 'SLA' }) as Question;
  const other = (index: number) => ({ ...question(`o${index}`, `t${index}`), kind: 'definition_for_term', prompt: 'Beacon schedule' }) as Question;
  const bank = (others: number, acronyms: number) => [...Array.from({ length: others }, (_, index) => other(index)), ...Array.from({ length: acronyms }, (_, index) => acronym(index))];

  it('are at most a third of a test while there are others; a test of acronyms only stays whole', () => {
    for (const [others, acronyms, count, expected] of [
      [40, 40, 10, [7, 3]],
      [4, 20, 10, [4, 2]],
      [20, 1, 10, [9, 1]],
      [2, 9, 40, [2, 1]],
      [1, 9, 10, [1, 9]],
      [0, 6, 10, [0, 6]],
      [6, 0, 10, [6, 0]],
    ] as const) {
      const share = testShare(count, others, acronyms);
      assert.deepEqual([share.others, share.acronyms], expected, `${others} others, ${acronyms} acronyms, ${count} asked`);
      const questions = bank(others, acronyms);
      assert.equal(testSize(questions, count), share.others + share.acronyms);
      const mock = selectMockQuestions(questions.map((entry) => ({ question: entry, moduleId: 'm' })), count, seeded('x', 'y'));
      const practice = selectModuleQuestions(questions, new Map(), seeded('x', 'y'), count);
      for (const picked of [mock, practice]) assert.deepEqual([picked.filter((id) => id.startsWith('o')).length, picked.filter((id) => id.startsWith('a')).length], expected);
    }
  });

  it('keep their share in every part of an ordered list', () => {
    const balanced = balanceAcronyms(bank(9, 30));
    assert.equal(balanced.length, 13);
    for (let size = 3; size <= balanced.length; size += 1) assert.ok(balanced.slice(0, size).filter(isAcronymQuestion).length <= size / 3, String(size));
    assert.equal(balanceAcronyms(bank(1, 4)).length, 5);
  });
});

describe('scoring and mastery', () => {
  const lookup = new Map([
    ['q1', { question: question('q1', 't1', 2), moduleId: 'm1', activityId: 'a' }],
    ['q2', { question: question('q2', 't2', 0), moduleId: 'm1', activityId: 'a' }],
    ['q3', { question: question('q3', 't3', 3), moduleId: 'm2', activityId: 'a' }],
    ['q4', { question: question('q4', 't4', 1), moduleId: 'm2', activityId: 'a' }],
  ]);

  it('scores on the server: unanswered questions count as wrong, with a per-module breakdown', () => {
    const score = scoreAttempt(['q1', 'q2', 'q3', 'q4'], { q1: { choice: 2 }, q2: { choice: 1 }, q3: { choice: 3 } }, (id) => lookup.get(id));
    assert.deepEqual(score, {
      correctCount: 2,
      total: 4,
      percent: 50,
      modules: [
        { activityId: 'a', moduleId: 'm1', correct: 1, total: 2 },
        { activityId: 'a', moduleId: 'm2', correct: 1, total: 2 },
      ],
    });
  });

  it('module states: not started, reading, practising, mastered (all sections read and a practice score of 80 %)', () => {
    assert.equal(MASTERY_PERCENT, 80);
    const sections = ['m1s1', 'm1s2'];
    assert.equal(moduleState(sections, new Set(), null), 'not_started');
    assert.equal(moduleState(sections, new Set(['m1s1']), null), 'reading');
    assert.equal(moduleState(sections, new Set(['m1s1', 'm1s2']), null), 'reading');
    assert.equal(moduleState(sections, new Set(), 90), 'practising');
    assert.equal(moduleState(sections, new Set(['m1s1', 'm1s2']), 79), 'practising');
    assert.equal(moduleState(sections, new Set(['m1s1']), 100), 'practising');
    assert.equal(moduleState(sections, new Set(['m1s1', 'm1s2']), 80), 'mastered');
  });
});

describe('the mock exam question count (staff edit)', () => {
  const pack = { modules: [], mockExam: { questionCount: 40, timeLimitMinutes: 60, passPercent: 65, bankSize: 88 } } as unknown as StudyPack;

  it('sets 1–100 questions, never marking anything edited', () => {
    const { pack: next, summary } = applyEdits(pack, [{ target: 'mockExam', id: 'mockExam', questionCount: 12 }]);
    assert.deepEqual(next.mockExam, { questionCount: 12, timeLimitMinutes: 60, passPercent: 65, bankSize: 88 });
    assert.deepEqual(summary, [{ target: 'mockExam', id: 'mockExam', fields: ['questionCount'] }]);
    assert.equal(pack.mockExam.questionCount, 40, 'the original pack is not changed');
    for (const bad of [0, 101, 2.5]) assert.throws(() => applyEdits(pack, [{ target: 'mockExam', id: 'mockExam', questionCount: bad }]), StudyPackEditError);
    assert.throws(() => applyEdits(pack, [{ target: 'mockExam', id: 'other', questionCount: 5 }]), StudyPackEditError);
    assert.throws(() => applyEdits(pack, [{ target: 'mockExam', id: 'mockExam', questionCount: 5, excluded: true }]), StudyPackEditError);
    assert.throws(() => applyEdits(pack, [{ target: 'mockExam', id: 'mockExam', title: 'x' }]), StudyPackEditError);
  });
});
