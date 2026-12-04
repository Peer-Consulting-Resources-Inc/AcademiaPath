/**
 * AP-RUBRIC-01: rubric performance levels (optional per criterion) and per-criterion comments. The model's rules run
 * without a database; the API (authoring, approval, snapshots, grading by level, release gating, audit) runs against a
 * temporary PostgreSQL database with the shared five-role world (skipped unless TEST_DATABASE_URL is set). Tests run in
 * order and build on each other. Synthetic users and content only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { assignmentFromInput, validateScores, type AssignmentInput } from '../../src/assignments/model.js';
import type { RubricCriterion } from '../../src/db/schema/index.js';
import { ApiProblem } from '../../src/http/errors.js';
import { testServerUrl } from '../helpers/database.js';
import { createWorld, expectProblem, IN_A, ROLES, type Person, type Role, type World } from '../helpers/authz.js';

type Level = { id: string; title: string; description: string | null; points: number };
type Criterion = { id: string; title: string; description: string | null; maxPoints: number; levels: Level[] };
type Score = { criterionId: string; title: string; points: number; maxPoints: number; level: Level | null; levels: Level[]; comment: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DAY = 86_400_000;
const CONTENT_LEVELS = [
  { title: 'Excelente', description: '  Ideas completas y bien sustentadas.  ', points: 5 },
  { title: 'Bueno', description: null, points: 3 },
  { title: 'Insuficiente', points: 0 },
];
const ARGUMENT_LEVELS = [
  { title: 'Sólida', description: 'Cada afirmación tiene evidencia.', points: 4 },
  { title: 'Débil', points: 1 },
];
/** Two levelled criteria and one points-only criterion. */
const RUBRIC = [
  { title: 'Contenido', maxPoints: 5, levels: CONTENT_LEVELS },
  { title: 'Argumentación', maxPoints: 4, levels: ARGUMENT_LEVELS },
  { title: 'Redacción', description: 'Ortografía y claridad', maxPoints: 3 },
];
const COMMENT = 'Buen uso de ejemplos; profundiza en el segundo argumento.';

const problemOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ApiProblem, String(error));
    return error;
  }
  assert.fail('expected an ApiProblem');
};
const input = (rubric: AssignmentInput['rubric']): AssignmentInput => ({ title: 'Ensayo', instructions: 'Escribe.', dueAt: '2027-05-01T00:00:00Z', rubric });

describe('rubric levels: the model (no database)', () => {
  it('keeps levels in order with server-generated ids, trims text, and leaves points-only criteria as they were', () => {
    const { rubric } = assignmentFromInput(input(RUBRIC));
    const [content, argument, writing] = rubric as RubricCriterion[];
    assert.deepEqual(content!.levels!.map((l) => [l.title, l.description, l.points]), [
      ['Excelente', 'Ideas completas y bien sustentadas.', 5],
      ['Bueno', null, 3],
      ['Insuficiente', null, 0],
    ]);
    assert.ok([...content!.levels!, ...argument!.levels!].every((l) => UUID.test(l.id)));
    assert.equal(new Set([...content!.levels!, ...argument!.levels!].map((l) => l.id)).size, 5, 'every level has its own id');
    assert.ok(!('levels' in writing!), 'a criterion without levels is stored exactly as before');
    const again = assignmentFromInput(input(RUBRIC)).rubric[0]!;
    assert.notEqual(again.levels![0]!.id, content!.levels![0]!.id, 'ids are regenerated on every save, like criterion ids');
  });

  it('rejects levels whose points are not strictly descending, exceed the maximum, or whose top level is not the maximum, with field errors', () => {
    const cases: Array<[number, Array<{ title: string; points: number }>, Array<{ field: string; code: string }>]> = [
      [5, [{ title: 'A', points: 5 }, { title: 'B', points: 5 }], [{ field: '/body/rubric/0/levels/1/points', code: 'levels_not_descending' }]],
      [5, [{ title: 'A', points: 5 }, { title: 'B', points: 2 }, { title: 'C', points: 3 }], [{ field: '/body/rubric/0/levels/2/points', code: 'levels_not_descending' }]],
      [5, [{ title: 'A', points: 4 }, { title: 'B', points: 2 }], [{ field: '/body/rubric/0/levels/0/points', code: 'top_level_not_max' }]],
      [5, [{ title: 'A', points: 6 }, { title: 'B', points: 5 }], [{ field: '/body/rubric/0/levels/0/points', code: 'level_points_range' }]],
      [5, [{ title: 'A', points: 5 }, { title: 'B', points: -1 }], [{ field: '/body/rubric/0/levels/1/points', code: 'level_points_range' }]],
      [5, [{ title: 'A', points: 5 }, { title: 'B', points: 2.5 }], [{ field: '/body/rubric/0/levels/1/points', code: 'level_points_range' }]],
    ];
    for (const [maxPoints, levels, errors] of cases) {
      const problem = problemOf(() => assignmentFromInput(input([{ title: 'Contenido', maxPoints, levels }])));
      assert.deepEqual([problem.status, problem.code], [422, 'INVALID_RUBRIC_LEVELS'], JSON.stringify(levels));
      assert.deepEqual(problem.errors, errors, JSON.stringify(levels));
    }
    // The second criterion's errors point at it.
    const second = problemOf(() => assignmentFromInput(input([{ title: 'A', maxPoints: 2 }, { title: 'B', maxPoints: 3, levels: [{ title: 'x', points: 2 }, { title: 'y', points: 0 }] }])));
    assert.deepEqual(second.errors, [{ field: '/body/rubric/1/levels/0/points', code: 'top_level_not_max' }]);
  });

  it('scores: a level of this criterion in the snapshot, derived points, optional trimmed comments', () => {
    const rubric = assignmentFromInput(input(RUBRIC)).rubric;
    const [content, argument, writing] = rubric;
    const good = (overrides: Partial<Record<'content' | 'argument' | 'writing', object>> = {}) => [
      { criterionId: content!.id, levelId: content!.levels![1]!.id, comment: `  ${COMMENT}  `, ...overrides.content },
      { criterionId: argument!.id, levelId: argument!.levels![0]!.id, ...overrides.argument },
      { criterionId: writing!.id, points: 2, comment: '   ', ...overrides.writing },
    ];
    const scored = validateScores(rubric, good());
    assert.deepEqual(scored.map((s) => [s.points, s.levelId, s.comment]), [
      [3, content!.levels![1]!.id, COMMENT],
      [4, argument!.levels![0]!.id, null],
      [2, null, null],
    ]);
    const refused = (scores: object[], why: string) => assert.equal(problemOf(() => validateScores(rubric, scores as never)).code, 'INVALID_RUBRIC_SCORES', why);
    refused(good({ content: { levelId: argument!.levels![0]!.id } }), 'a level of another criterion');
    refused(good({ content: { levelId: '00000000-0000-4000-8000-000000000000' } }), 'an unknown level');
    refused(good({ content: { levelId: undefined } }), 'no level on a levelled criterion');
    refused(good({ content: { points: 3 } }), 'manual points on a levelled criterion');
    refused(good({ writing: { levelId: content!.levels![0]!.id } }), 'a level on a points-only criterion');
    refused(good({ writing: { points: undefined } }), 'no points on a points-only criterion');
    refused(good({ writing: { comment: 'x'.repeat(2001) } }), 'a comment over 2,000 characters');
    assert.equal(validateScores(rubric, good({ writing: { comment: 'x'.repeat(2000) } }))[2]!.comment!.length, 2000);
  });
});

describe('rubric levels and comments (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  const ids: Record<string, string> = {};
  /** Rubrics as approved when the student (`first`) and the classmate (`second`) submitted. */
  const snapshots: Record<'first' | 'second' | 'other', Criterion[]> = { first: [], second: [], other: [] };
  const id = (key: string) => {
    assert.ok(ids[key], `missing fixture ${key}`);
    return ids[key]!;
  };
  const A = () => `/courses/${w.courses.A.id}`;
  const act = (activityId: string) => w.activityUrl('A', activityId);
  const due = () => new Date(w.app.now().getTime() + 7 * DAY).toISOString();
  const assignment = (title: string, rubric: unknown = RUBRIC) => ({ type: 'assignment', title, instructions: `${title}: escribe un ensayo.`, dueAt: due(), rubric });
  const create = () => `${A()}/sections/${w.courses.A.sectionId}/activities`;
  const gradeUrl = (submission: string, activity = id('essay')) => `${act(activity)}/submissions/${submission}/grade`;
  const detailUrl = (submission: string, activity = id('essay')) => `${act(activity)}/submissions/${submission}`;
  /** Scores for a submission's rubric snapshot: level titles for levelled criteria, points otherwise. */
  const scoresFor = (rubric: Criterion[], choice: Record<string, string | number>, comments: Record<string, string> = {}) =>
    rubric.map((criterion) => ({
      criterionId: criterion.id,
      ...(criterion.levels.length ? { levelId: criterion.levels.find((l) => l.title === choice[criterion.title])!.id } : { points: choice[criterion.title] as number }),
      ...(comments[criterion.title] !== undefined ? { comment: comments[criterion.title] } : {}),
    }));
  const firstScores = (comment = COMMENT) => ({ scores: scoresFor(snapshots.first, { Contenido: 'Bueno', Argumentación: 'Sólida', Redacción: 2 }, { Contenido: comment, Redacción: 'Revisa las tildes.' }), feedback: 'Buen trabajo.' });
  const callers: Array<Person | null> = [null, 'outsider', 'studentB', ...ROLES.map((role) => IN_A[role])];
  const expected = (byRole: Record<Role, number>, other = 404) => (who: Person | null) =>
    who === null ? 401 : who === 'outsider' || who === 'studentB' ? other : byRole[(Object.keys(IN_A) as Role[]).find((role) => IN_A[role] === who)!];
  const roles = (administrator: number, design_team: number, instructor: number, non_editing_instructor: number, student: number) => ({ administrator, design_team, instructor, non_editing_instructor, student });

  before(async () => {
    w = await createWorld();
  });
  after(async () => {
    await w?.close();
  });

  it('authoring: administrators, the design team and instructors add levels; non-editing instructors and students cannot', async () => {
    const status = expected(roles(201, 201, 201, 403, 403));
    for (const who of callers) {
      const res = await w.call(who, 'POST', create(), { payload: assignment(`Ensayo de ${who ?? 'anónimo'}`) });
      assert.equal(res.statusCode, status(who), `${who}: ${res.body}`);
      if (res.statusCode === 201) {
        const rubric = res.json().content.rubric as Criterion[];
        assert.deepEqual(rubric.map((c) => [c.title, c.levels.map((l) => [l.title, l.points])]), [
          ['Contenido', [['Excelente', 5], ['Bueno', 3], ['Insuficiente', 0]]],
          ['Argumentación', [['Sólida', 4], ['Débil', 1]]],
          ['Redacción', []],
        ]);
        assert.equal(rubric[0]!.levels[0]!.description, 'Ideas completas y bien sustentadas.');
        assert.equal(res.json().content.totalPoints, 12);
      }
    }
    ids.essay = (await w.createActivity('A', assignment('Ensayo final'))).id;
    ids.other = (await w.createActivity('A', assignment('Otro ensayo'))).id;
  });

  it('validation: 1 or 7 levels, lengths, types and unknown fields are 400; point rules are 422 with field errors', async () => {
    const post = (rubric: unknown) => w.call('instructor', 'POST', create(), { payload: assignment('Inválido', rubric) });
    const two = [{ title: 'Alto', points: 5 }, { title: 'Bajo', points: 0 }];
    for (const [why, rubric] of [
      ['one level', [{ title: 'C', maxPoints: 5, levels: [{ title: 'Único', points: 5 }] }]],
      ['seven levels', [{ title: 'C', maxPoints: 6, levels: Array.from({ length: 7 }, (_, i) => ({ title: `N${i}`, points: 6 - i })) }]],
      ['empty list', [{ title: 'C', maxPoints: 5, levels: [] }]],
      ['title over 100', [{ title: 'C', maxPoints: 5, levels: [{ title: 'x'.repeat(101), points: 5 }, two[1]] }]],
      ['blank title', [{ title: 'C', maxPoints: 5, levels: [{ title: '   ', points: 5 }, two[1]] }]],
      ['description over 1000', [{ title: 'C', maxPoints: 5, levels: [{ title: 'A', description: 'x'.repeat(1001), points: 5 }, two[1]] }]],
      ['decimal points', [{ title: 'C', maxPoints: 5, levels: [two[0], { title: 'B', points: 1.5 }] }]],
      ['negative points', [{ title: 'C', maxPoints: 5, levels: [two[0], { title: 'B', points: -1 }] }]],
      ['client-chosen id', [{ title: 'C', maxPoints: 5, levels: [{ id: '00000000-0000-4000-8000-000000000000', title: 'A', points: 5 }, two[1]] }]],
      ['unknown field', [{ title: 'C', maxPoints: 5, levels: [{ title: 'A', points: 5, color: 'green' }, two[1]] }]],
    ] as const) {
      expectProblem(await post(rubric), 400, 'VALIDATION_ERROR');
      void why;
    }
    const res = await post([{ title: 'C', maxPoints: 5, levels: [{ title: 'A', points: 4 }, { title: 'B', points: 4 }] }]);
    expectProblem(res, 422, 'INVALID_RUBRIC_LEVELS');
    assert.deepEqual(res.json().errors, [
      { field: '/body/rubric/0/levels/0/points', code: 'top_level_not_max' },
      { field: '/body/rubric/0/levels/1/points', code: 'levels_not_descending' },
    ]);
    // Six levels and a null description are fine.
    const six = Array.from({ length: 6 }, (_, i) => ({ title: `N${i}`, description: i ? null : 'Mejor', points: 10 - 2 * i }));
    assert.equal((await post([{ title: 'C', maxPoints: 10, levels: six }])).statusCode, 201);
  });

  it('levels are approved content: students see the approved levels before submitting; edits wait for approval; submissions keep their snapshot', async () => {
    await w.approve('A', id('essay'));
    await w.approve('A', id('other'));
    const studentView = async () => (await w.ok<{ content: { rubric: Criterion[] } }>('student', 'GET', act(id('essay')), 200)).content.rubric;
    assert.deepEqual((await studentView()).map((c) => c.levels.map((l) => l.title)), [['Excelente', 'Bueno', 'Insuficiente'], ['Sólida', 'Débil'], []]);
    const first = await w.ok<{ id: string }>('student', 'POST', `${act(id('essay'))}/submissions`, 201, { payload: { body: 'Mi ensayo final.' } });
    ids.first = first.id;
    ids.otherSubmission = (await w.ok<{ id: string }>('student', 'POST', `${act(id('other'))}/submissions`, 201, { payload: { body: 'Otro ensayo.' } })).id;

    // The instructor revises the levels: students keep the approved version until the design team approves the edit.
    const revised = [{ ...RUBRIC[0], levels: [{ title: 'Sobresaliente', points: 5 }, { title: 'En proceso', points: 2 }] }, RUBRIC[1], RUBRIC[2]];
    await w.ok('instructor', 'PUT', act(id('essay')), 200, { payload: { title: 'Ensayo final', instructions: 'Ensayo final: escribe un ensayo.', dueAt: due(), rubric: revised } });
    assert.deepEqual((await studentView())[0]!.levels.map((l) => l.title), ['Excelente', 'Bueno', 'Insuficiente'], 'unapproved edits are not shown to students');
    await w.approve('A', id('essay'));
    assert.deepEqual((await studentView())[0]!.levels.map((l) => l.title), ['Sobresaliente', 'En proceso']);
    ids.second = (await w.ok<{ id: string }>('classmate', 'POST', `${act(id('essay'))}/submissions`, 201, { payload: { body: 'Ensayo del compañero.' } })).id;

    const rubricOf = async (submission: string, activity = id('essay')) => (await w.ok<{ rubric: Criterion[] }>('instructor', 'GET', detailUrl(submission, activity), 200)).rubric;
    snapshots.first = await rubricOf(ids.first!);
    snapshots.second = await rubricOf(ids.second!);
    snapshots.other = await rubricOf(id('otherSubmission'), id('other'));
    assert.deepEqual(snapshots.first[0]!.levels.map((l) => l.title), ['Excelente', 'Bueno', 'Insuficiente'], 'the first submission keeps the rubric it was submitted against');
    assert.deepEqual(snapshots.second[0]!.levels.map((l) => l.title), ['Sobresaliente', 'En proceso']);
    // Revising again does not change either snapshot.
    await w.ok('instructor', 'PUT', act(id('essay')), 200, { payload: { title: 'Ensayo final', instructions: 'Ensayo final: escribe un ensayo.', dueAt: due(), rubric: RUBRIC } });
    await w.approve('A', id('essay'));
    assert.deepEqual(await rubricOf(ids.first!), snapshots.first);
    assert.deepEqual(await rubricOf(ids.second!), snapshots.second);
  });

  it('grading by level: instructors and non-editing instructors grade; nobody else (existing permissions)', async () => {
    const status = expected(roles(403, 403, 200, 200, 403));
    for (const who of callers) {
      const res = await w.call(who, 'PUT', gradeUrl(id('first')), { payload: firstScores() });
      assert.equal(res.statusCode, status(who), `${who}: ${res.body}`);
    }
    const detail = await w.ok<{ grade: { points: number; maxPoints: number }; scores: Score[] }>('instructor', 'GET', detailUrl(id('first')), 200);
    assert.deepEqual([detail.grade.points, detail.grade.maxPoints], [9, 12], 'points come from the chosen levels: 3 + 4 + 2');
    assert.deepEqual(detail.scores.map((s) => [s.title, s.points, s.level?.title ?? null, s.comment]), [
      ['Contenido', 3, 'Bueno', COMMENT],
      ['Argumentación', 4, 'Sólida', null],
      ['Redacción', 2, null, 'Revisa las tildes.'],
    ]);
    assert.deepEqual(detail.scores[0]!.levels.map((l) => l.title), ['Excelente', 'Bueno', 'Insuficiente'], 'the scale the grader chose from');
  });

  it('grading rules: a level of another criterion, another submission or a stale rubric is refused; levels are required and points derived', async () => {
    const [content, argument, writing] = snapshots.first;
    const base = firstScores().scores;
    const put = (scores: object[]) => w.call('assistant', 'PUT', gradeUrl(id('first')), { payload: { scores } });
    const swap = (index: number, change: object) => base.map((s, i) => (i === index ? { criterionId: s.criterionId, ...change } : s));
    const refused = async (scores: object[], why: string, status = 422, code = 'INVALID_RUBRIC_SCORES') => {
      const res = await put(scores);
      assert.equal(res.statusCode, status, `${why}: ${res.body}`);
      assert.equal(res.json().code, code, why);
    };
    await refused(swap(0, { levelId: argument!.levels[0]!.id }), 'a level of another criterion');
    await refused(swap(0, { levelId: snapshots.other[0]!.levels[0]!.id }), 'a level from another submission’s rubric');
    await refused(swap(0, { levelId: snapshots.second[0]!.levels[0]!.id }), 'a level of the current (stale for this submission) rubric');
    await refused(swap(0, {}), 'no level on a levelled criterion');
    await refused(swap(0, { levelId: content!.levels[0]!.id, points: 1 }), 'manual points on a levelled criterion');
    await refused(swap(2, { levelId: content!.levels[0]!.id, points: 2 }), 'a level on a points-only criterion');
    await refused(swap(0, { levelId: content!.levels[0]!.id, comment: 'x'.repeat(2001) }), 'a comment over 2,000 characters', 400, 'VALIDATION_ERROR');
    await refused(swap(0, { levelId: content!.levels[0]!.id, extra: true }), 'an unknown field', 400, 'VALIDATION_ERROR');
    void writing;
    // The classmate's submission is graded with its own snapshot.
    await w.ok('assistant', 'PUT', gradeUrl(id('second')), 200, { payload: { scores: scoresFor(snapshots.second, { Contenido: 'En proceso', Argumentación: 'Débil', Redacción: 3 }) } });
    const second = await w.ok<{ grade: { points: number } }>('instructor', 'GET', detailUrl(id('second')), 200);
    assert.equal(second.grade.points, 2 + 1 + 3);
    // A comment of exactly 2,000 characters is accepted; nothing changed is not a new revision.
    const long = 'y'.repeat(2000);
    await w.ok('instructor', 'PUT', gradeUrl(id('first')), 200, { payload: firstScores(long) });
    const revisions = async () => (await w.database.pool.query<{ revision: number }>('SELECT revision FROM grades WHERE submission_id = $1', [id('first')])).rows[0]!.revision;
    const before = await revisions();
    await w.ok('instructor', 'PUT', gradeUrl(id('first')), 200, { payload: firstScores(long) });
    assert.equal(await revisions(), before, 'an identical grade is not recorded again');
    await w.ok('instructor', 'PUT', gradeUrl(id('first')), 200, { payload: firstScores() });
    assert.equal(await revisions(), before + 1, 'a changed comment is a new revision');
  });

  it('graders always see levels and comments; students see none of it before release and all of it after', async () => {
    const view = expected(roles(200, 403, 200, 200, 403));
    for (const who of callers) {
      const res = await w.call(who, 'GET', detailUrl(id('first')), {});
      assert.equal(res.statusCode, view(who), `${who}: ${res.body}`);
      if (res.statusCode === 200) assert.ok(res.body.includes(COMMENT), `${who} sees the comment`);
    }
    const mine = () => w.call('student', 'GET', `${act(id('essay'))}/submissions/mine`, {});
    const grades = () => w.call('student', 'GET', `${A()}/grades/mine`, {});
    for (const res of [await mine(), await grades()]) {
      assert.equal(res.statusCode, 200, res.body);
      assert.ok(!res.body.includes(COMMENT) && !res.body.includes('Revisa las tildes') && !res.body.includes('Bueno'), 'nothing of the grade before release');
    }
    assert.equal((await mine()).json().submission.grade, null);

    await w.ok('instructor', 'POST', `${act(id('essay'))}/grades/release`, 200);
    const released = (await mine()).json().submission.grade as { points: number; criteria: Score[] };
    assert.equal(released.points, 9);
    assert.deepEqual(released.criteria.map((c) => [c.title, c.points, c.level && [c.level.title, c.level.description], c.comment]), [
      ['Contenido', 3, ['Bueno', null], COMMENT],
      ['Argumentación', 4, ['Sólida', 'Cada afirmación tiene evidencia.'], null],
      ['Redacción', 2, null, 'Revisa las tildes.'],
    ]);
    assert.deepEqual(released.criteria[0]!.levels.map((l) => [l.title, l.points]), [['Excelente', 5], ['Bueno', 3], ['Insuficiente', 0]], 'the whole scale, for the grid');
    const item = (await grades()).json().items.find((i: { activityId: string }) => i.activityId === id('essay'));
    assert.deepEqual(item.grade.criteria, released.criteria, 'the grades page shows the same released detail');

    // A later change stays hidden until it is released again.
    await w.ok('instructor', 'PUT', gradeUrl(id('first')), 200, { payload: firstScores('Comentario revisado.') });
    assert.equal((await mine()).json().submission.grade.criteria[0].comment, COMMENT);
    assert.ok(!(await grades()).body.includes('Comentario revisado.'));
    await w.ok('instructor', 'POST', `${act(id('essay'))}/grades/release`, 200);
    assert.equal((await mine()).json().submission.grade.criteria[0].comment, 'Comentario revisado.');
  });

  it('points-only rubrics and grades recorded before levels existed are unaffected', async () => {
    const plain = await w.assignment('A', 'Tarea sin niveles');
    const content = await w.ok<{ content: { rubric: Criterion[] } }>('student', 'GET', act(plain.id), 200);
    assert.deepEqual(content.content.rubric.map((c) => [c.title, c.maxPoints, c.levels]), [['Content', 5, []], ['Style', 4, []]]);
    const submission = await w.ok<{ id: string }>('classmate', 'POST', `${act(plain.id)}/submissions`, 201, { payload: { body: 'Sin niveles.' } });
    const graded = await w.ok<{ grade: { points: number }; scores: Score[] }>('instructor', 'PUT', gradeUrl(submission.id, plain.id), 200, {
      payload: { scores: [{ criterionId: plain.rubric[0], points: 4 }, { criterionId: plain.rubric[1], points: 3 }], feedback: 'Bien.' },
    });
    assert.equal(graded.grade.points, 7);
    assert.deepEqual(graded.scores.map((s) => [s.points, s.level, s.levels, s.comment]), [[4, null, [], null], [3, null, [], null]]);
    await w.ok('instructor', 'POST', `${act(plain.id)}/grades/release`, 200);
    // A grade released before this change has the old detail shape: it still reads, with no level or comment.
    await w.database.pool.query(
      `UPDATE grades SET released_detail = jsonb_build_object('feedback', 'Bien.', 'criteria',
         (SELECT jsonb_agg(c - 'level' - 'levels' - 'comment') FROM jsonb_array_elements(released_detail -> 'criteria') c))
       WHERE submission_id = $1`,
      [submission.id],
    );
    const old = await w.ok<{ submission: { grade: { points: number; criteria: Score[] } } }>('classmate', 'GET', `${act(plain.id)}/submissions/mine`, 200);
    assert.deepEqual(old.submission.grade.criteria.map((c) => [c.points, c.level, c.levels, c.comment]), [[4, null, [], null], [3, null, [], null]]);
  });

  it('the grading audit records level ids and comment lengths, never comment text', async () => {
    const rows = (await w.database.pool.query<{ metadata: { after: Record<string, unknown> } }>(
      "SELECT metadata FROM audit_log WHERE action = 'assignment.graded' AND entity_id = $1 ORDER BY created_at",
      [id('first')],
    )).rows;
    assert.ok(rows.length >= 3);
    const last = rows.at(-1)!.metadata.after;
    const [content, argument, writing] = snapshots.first;
    assert.deepEqual(last.levels, { [content!.id]: content!.levels[1]!.id, [argument!.id]: argument!.levels[0]!.id });
    assert.deepEqual(last.commentLengths, { [content!.id]: 'Comentario revisado.'.length, [writing!.id]: 'Revisa las tildes.'.length });
    const all = JSON.stringify(rows);
    for (const text of [COMMENT, 'Comentario revisado.', 'Revisa las tildes.', 'y'.repeat(50)]) assert.ok(!all.includes(text), `no comment text: ${text.slice(0, 20)}`);
  });
});
