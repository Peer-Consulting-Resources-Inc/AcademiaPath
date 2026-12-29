/**
 * AP-ANALYTICS-01 at-risk students report through the API, with a controlled server clock (2026-10-15, about half way
 * through the 2026-2 term, so the expected pace is 50 %). Students' records are planted with exact timestamps.
 *
 * Course A: "student" (one overdue assignment, released grades 5/10 and 6/10 = 55 % — the first changed to 9/10 since
 * release and a 10/10 never released, which must never count —, last activity 10 days ago, 3 of 8 activities done =
 * 37 %, 13 points behind), "classmate" (everything done, released 95 %, active yesterday), "lurker" (for the activity
 * sources), "leaver" (enrollment made inactive) and four students whose names start with =, +, - and @ (CSV).
 * Against a temporary PostgreSQL database (skipped unless TEST_DATABASE_URL is set). Tests run in order.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { testServerUrl } from '../helpers/database.js';
import { createWorld, expectProblem, PEOPLE, type Person, type World } from '../helpers/authz.js';

const DAY = 86_400_000;
const NOW = new Date('2026-10-15T15:00:00.000Z');
const ago = (days: number, extraMs = 0) => new Date(NOW.getTime() - days * DAY - extraMs);
const ahead = (days: number) => new Date(NOW.getTime() + days * DAY);
const DEFAULTS = { lowGradePercent: 60, minReleasedGrades: 2, inactivityDays: 7, paceGapPoints: 25, missingWorkHigh: 2 };

type Signal = { type: string; reason: string } & Record<string, unknown>;
type Item = {
  student: { id: string; email: string; givenName: string; familyName: string };
  level: 'high' | 'medium' | 'none';
  signals: Signal[];
  missingAssignments: Array<{ activityId: string; title: string; deadline: string }>;
  missingCount: number;
  releasedAverage: number | null;
  releasedGrades: number;
  completionPercent: number | null;
  lastActivityAt: string | null;
  daysInactive: number;
};
type Report = {
  generatedAt: string;
  course: { running: boolean; notRunningReason: string | null; startsOn: string | null; endsOn: string | null; expectedPercent: number | null };
  thresholds: typeof DEFAULTS & { isDefault: boolean; updatedAt: string | null };
  summary: { high: number; medium: number; none: number; total: number };
  items: Item[];
  nextCursor: string | null;
};

/** RFC 4180 fields (all quoted by the exporter), without the byte order mark. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  for (const line of text.replace(/^﻿/, '').split('\r\n').filter(Boolean)) {
    const fields: string[] = [];
    let i = 0;
    while (i < line.length) {
      assert.equal(line[i], '"', `quoted field in ${line}`);
      let value = '';
      i += 1;
      for (;;) {
        if (line[i] === '"' && line[i + 1] === '"') {
          value += '"';
          i += 2;
        } else if (line[i] === '"') {
          i += 1;
          break;
        } else {
          value += line[i];
          i += 1;
        }
      }
      fields.push(value);
      if (line[i] === ',') i += 1;
    }
    rows.push(fields);
  }
  return rows;
}

describe('at-risk students report (AP-ANALYTICS-01, PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  let current = NOW;
  const ids: Record<string, string> = {};
  const users: Record<string, string> = {};
  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await w.database.pool.query(text, params)).rows as T[];
  const A = () => `/courses/${w.courses.A.id}`;
  const report = async (who: Person = 'instructor', query = '') => w.ok<Report>(who, 'GET', `${A()}/at-risk${query}`, 200);
  const item = async (userId: string, query = '') => (await report('instructor', query)).items.find((i) => i.student.id === userId);
  const setThresholds = (values: Partial<typeof DEFAULTS>, who: Person = 'instructor') =>
    w.ok(who, 'PUT', `${A()}/at-risk/thresholds`, 200, { payload: { ...DEFAULTS, ...values } });
  const types = (row: Item | undefined) => (row?.signals ?? []).map((s) => s.type).sort();

  const enrollmentOf = async (userId: string) => (await sql<{ id: string }>('SELECT id FROM enrollments WHERE course_id = $1 AND user_id = $2', [w.courses.A.id, userId]))[0]!.id;
  const submit = async (activityId: string, userId: string, at: Date) =>
    (
      await sql<{ id: string }>(
        `INSERT INTO assignment_submissions (course_id, activity_id, user_id, enrollment_id, body, rubric, max_points, assignment_version_approved_at, due_at, is_late, submitted_at)
         VALUES ($1, $2, $3, $4, 'Mi trabajo', '[{"id":"7c9e6679-7425-40de-944b-e07fc1f90ae7","title":"Contenido","description":null,"maxPoints":10,"levels":[]}]'::jsonb, 10, $5, $5, false, $5) RETURNING id`,
        [w.courses.A.id, activityId, userId, await enrollmentOf(userId), at],
      )
    )[0]!.id;
  /** A grade of an assignment submission: current points, and (optionally) the released ones of revision 1. */
  const grade = async (activityId: string, userId: string, submissionId: string, points: number, released: number | null, revision = 1) =>
    sql(
      `INSERT INTO grades (course_id, activity_id, user_id, enrollment_id, source, submission_id, points, max_points, graded_by_user_id, graded_at, revision,
                           released_revision, released_points, released_max_points, released_detail, released_at, released_by_user_id)
       VALUES ($1, $2, $3, $4, 'assignment', $5, $6, 10, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        w.courses.A.id, activityId, userId, await enrollmentOf(userId), submissionId, points, w.userId('instructor'), ago(9), revision,
        released === null ? null : 1, released, released === null ? null : 10, released === null ? null : JSON.stringify({ feedback: null, criteria: [] }),
        released === null ? null : ago(9), released === null ? null : w.userId('instructor'),
      ],
    );
  const complete = async (activityId: string, userId: string, at: Date) =>
    sql('INSERT INTO activity_completions (activity_id, course_id, enrollment_id, user_id, completed_at) VALUES ($1, $2, $3, $4, $5)', [activityId, w.courses.A.id, await enrollmentOf(userId), userId, at]);
  /** A forum reply: the topic assigns its number first (as the API does), then the post takes it. */
  const reply = async (authorId: string, body: string, at: Date) => {
    const [topic] = await sql<{ n: number }>('UPDATE forum_topics SET last_post_number = last_post_number + 1 WHERE id = $1 RETURNING last_post_number AS n', [ids.topic]);
    await sql('INSERT INTO forum_posts (course_id, topic_id, post_number, author_user_id, body, client_request_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)', [w.courses.A.id, ids.topic, topic!.n, authorId, body, randomUUID(), at]);
  };
  const newStudent = async (key: string, givenName: string, familyName = 'Quispe') => {
    const email = `${key}@academiapath.example`;
    const [row] = await sql<{ id: string }>('INSERT INTO users (email, given_name, family_name) VALUES ($1, $2, $3) RETURNING id', [email, givenName, familyName]);
    users[key] = row!.id;
    ids[`enrollment:${key}`] = (await w.ok('admin', 'POST', `${A()}/enrollments`, 201, { payload: { email, role: 'student' } })).id;
    await sql('UPDATE enrollments SET created_at = $1, activated_at = $1 WHERE id = $2', [ago(60), ids[`enrollment:${key}`]]);
  };
  const assignment = async (title: string, dueAt: Date, lateUntil: Date | null = null) => {
    const { id } = await w.createActivity('A', { type: 'assignment', title, instructions: `${title}: escribe.`, dueAt: dueAt.toISOString(), ...(lateUntil ? { lateUntil: lateUntil.toISOString() } : {}), rubric: [{ title: 'Contenido', maxPoints: 10 }] });
    return id;
  };

  before(async () => {
    w = await createWorld({ clock: () => current });
    users.student = w.userId('student');
    users.classmate = w.userId('classmate');
    ids.e1 = await assignment('Ensayo 1', ago(3));
    ids.e2 = await assignment('Ensayo 2', ago(2), ahead(1)); // the late window is still open
    ids.e3 = await assignment('Ensayo 3', ahead(5));
    ids.e4 = await assignment('Ensayo 4', ago(5));
    ids.draft = await assignment('Borrador', ago(4)); // never approved
    ids.hidden = await assignment('Oculta', ago(4));
    for (const key of ['e1', 'e2', 'e3', 'e4', 'hidden']) await w.approve('A', ids[key]!);
    await sql('UPDATE activities SET is_visible = false WHERE id = $1', [ids.hidden]);
    for (const n of [1, 2, 3, 4]) ids[`p${n}`] = await w.page('A', `Lectura ${n}`, `Texto ${n}.`, { approved: true });
    // A quiz for the attempt timestamps, hidden so the eligible activities stay the 4 assignments and 4 readings.
    ids.quiz = (await w.quiz('A', 'Cuestionario', { approved: true })).id;
    await sql('UPDATE activities SET is_visible = false WHERE id = $1', [ids.quiz]);
    // Everyone enrolled long ago (the inactivity baseline is the later of the course start and the enrollment).
    await sql('UPDATE enrollments SET created_at = $1, activated_at = $1 WHERE course_id = $2', [ago(60), w.courses.A.id]);

    const s2 = await submit(ids.e2!, users.student!, ago(12));
    const s3 = await submit(ids.e3!, users.student!, ago(11));
    const s4 = await submit(ids.e4!, users.student!, ago(10));
    await grade(ids.e2!, users.student!, s2, 9, 5, 2); // changed to 9/10 after 5/10 was released
    await grade(ids.e3!, users.student!, s3, 6, 6);
    await grade(ids.e4!, users.student!, s4, 10, null); // never released

    const c1 = await submit(ids.e1!, users.classmate!, ago(4));
    const c2 = await submit(ids.e2!, users.classmate!, ago(3));
    await submit(ids.e3!, users.classmate!, ago(2));
    await submit(ids.e4!, users.classmate!, ago(6));
    await grade(ids.e1!, users.classmate!, c1, 9, 9);
    await grade(ids.e2!, users.classmate!, c2, 10, 10);
    for (const n of [1, 2, 3, 4]) await complete(ids[`p${n}`]!, users.classmate!, ago(1 + n / 10));

    await newStudent('lurker', 'Lucía', 'Mamani');
    await newStudent('leaver', 'Pedro', 'Huamán');
    await w.ok('admin', 'PUT', `${A()}/enrollments/${ids['enrollment:leaver']}`, 200, { payload: { status: 'inactive' } });
    await newStudent('f1', '=HYPERLINK("http://x")', 'Uno');
    await newStudent('f2', '+51 999', 'Dos');
    await newStudent('f3', '-2+3', 'Tres');
    await newStudent('f4', '@SUM(A1)', 'Cuatro');
  });

  after(async () => {
    await w?.close();
  });

  it('flags a student with each signal, with readable reasons and numbers; the active classmate is not flagged', async () => {
    assert.equal((await w.call('instructor', 'GET', `${A()}/at-risk`)).headers['cache-control'], 'no-store');
    const body = await report();
    assert.deepEqual(body.course, { running: true, notRunningReason: null, startsOn: '2026-08-17', endsOn: '2026-12-11', expectedPercent: 50 });
    assert.deepEqual(body.thresholds, { ...DEFAULTS, isDefault: true, updatedAt: null });
    const student = body.items.find((i) => i.student.id === users.student)!;
    assert.equal(student.level, 'high');
    assert.deepEqual(types(student), ['inactivity', 'low_performance', 'missing_work']);
    const by = (type: string) => student.signals.find((s) => s.type === type)!;
    assert.deepEqual(by('missing_work'), { type: 'missing_work', reason: '1 overdue assignment with no submission', missingCount: 1, highThreshold: 2 });
    assert.deepEqual(by('low_performance'), {
      type: 'low_performance',
      reason: 'Released-grade average 55% is below 60% (2 released grades)',
      averagePercent: 55,
      thresholdPercent: 60,
      releasedGrades: 2,
      minimumReleasedGrades: 2,
    });
    assert.deepEqual(by('inactivity'), { type: 'inactivity', reason: 'No course activity for 10 days', daysInactive: 10, thresholdDays: 7, lastActivityAt: ago(10).toISOString() });
    // Only the past, visible, approved assignment without a submission: not the open late window, the future one,
    // the draft or the hidden one.
    assert.deepEqual(student.missingAssignments, [{ activityId: ids.e1, title: 'Ensayo 1', deadline: ago(3).toISOString() }]);
    assert.deepEqual(
      { missingCount: student.missingCount, releasedAverage: student.releasedAverage, releasedGrades: student.releasedGrades, completionPercent: student.completionPercent, lastActivityAt: student.lastActivityAt, daysInactive: student.daysInactive },
      { missingCount: 1, releasedAverage: 55, releasedGrades: 2, completionPercent: 37, lastActivityAt: ago(10).toISOString(), daysInactive: 10 },
    );
    const classmate = body.items.find((i) => i.student.id === users.classmate)!;
    assert.deepEqual([classmate.level, classmate.signals, classmate.missingCount, classmate.releasedAverage, classmate.completionPercent, classmate.daysInactive], ['none', [], 0, 95, 100, 1]);
  });

  it('each threshold at its boundary: just below and just above change the flag', async () => {
    await setThresholds({ lowGradePercent: 55 });
    assert.ok(!types(await item(users.student!)).includes('low_performance'), '55 % is not below 55 %');
    await setThresholds({ lowGradePercent: 56 });
    assert.ok(types(await item(users.student!)).includes('low_performance'));
    await setThresholds({ minReleasedGrades: 3 });
    assert.ok(!types(await item(users.student!)).includes('low_performance'), 'only 2 grades are released');
    await setThresholds({ inactivityDays: 11 });
    assert.ok(!types(await item(users.student!)).includes('inactivity'));
    await setThresholds({ inactivityDays: 10 });
    assert.ok(types(await item(users.student!)).includes('inactivity'), '10 whole days');
    // Expected 50 %, completed 37 %: a gap of 13 points.
    await setThresholds({ paceGapPoints: 13 });
    assert.ok(!types(await item(users.student!)).includes('behind_schedule'));
    await setThresholds({ paceGapPoints: 12 });
    const behind = (await item(users.student!))!.signals.find((s) => s.type === 'behind_schedule');
    assert.deepEqual(behind, { type: 'behind_schedule', reason: 'Completed 37% of the course; about 50% expected by now (a gap of 13 points; more than 12 allowed)', completionPercent: 37, expectedPercent: 50, gapPoints: 13, allowedGapPoints: 12 });
    // Only the missing-work signal left: medium below the high threshold, high at it.
    await setThresholds({ lowGradePercent: 50, inactivityDays: 30, paceGapPoints: 100, missingWorkHigh: 2 });
    assert.deepEqual([(await item(users.student!))!.level, types(await item(users.student!))], ['medium', ['missing_work']]);
    await setThresholds({ lowGradePercent: 50, inactivityDays: 30, paceGapPoints: 100, missingWorkHigh: 1 });
    assert.equal((await item(users.student!))!.level, 'high');
    await setThresholds({});
  });

  it('never uses unreleased grades, and lists only students with an active enrollment', async () => {
    const body = await report();
    const student = body.items.find((i) => i.student.id === users.student)!;
    // Released: 5/10 (although now 9/10) and 6/10; the 10/10 was never released.
    assert.deepEqual([student.releasedAverage, student.releasedGrades], [55, 2]);
    const lurker = body.items.find((i) => i.student.id === users.lurker)!;
    assert.deepEqual([lurker.releasedAverage, lurker.releasedGrades], [null, 0]);
    const listed = body.items.map((i) => i.student.id);
    assert.ok(!listed.includes(users.leaver!), 'inactive enrollment');
    for (const staff of ['instructor', 'designer', 'assistant', 'admin', 'studentB'] as const) assert.ok(!listed.includes(w.userId(staff)), staff);
    assert.equal(body.summary.total, 7, 'student, classmate, lurker and the four CSV students');
    assert.equal(body.summary.high + body.summary.medium + body.summary.none, 7);
  });

  it('every kind of student action counts as course activity (a time-limited attempt by its start)', async () => {
    const lurker = users.lurker!;
    const enrollment = await enrollmentOf(lurker);
    const last = async () => (await item(lurker))!.lastActivityAt;
    assert.equal(await last(), null);
    // Never active: counted from the course start (2026-08-17 in Lima, 59 days ago), the later of start and enrollment.
    assert.equal((await item(lurker))!.daysInactive, 59);
    const steps: Array<[string, (at: Date) => Promise<unknown>]> = [
      ['completion mark', (at) => complete(ids.p1!, lurker, at)],
      ['assignment submission', (at) => submit(ids.e1!, lurker, at)],
      [
        'quiz attempt started',
        async (at) => {
          await sql(
            `INSERT INTO quiz_attempts (course_id, activity_id, user_id, enrollment_id, attempt_number, attempt_limit, quiz_version_approved_at, max_score, status, started_at)
             VALUES ($1, $2, $3, $4, 1, 3, $5, 7, 'in_progress', $5)`,
            [w.courses.A.id, ids.quiz, lurker, enrollment, at],
          );
        },
      ],
      [
        'quiz attempt submitted',
        (at) => sql("UPDATE quiz_attempts SET status = 'submitted', submitted_at = $1, score = 3, graded_at = $1 WHERE user_id = $2 AND attempt_number = 1", [at, lurker]),
      ],
      [
        'forum topic',
        async (at) => {
          const [topic] = await sql<{ id: string }>(
            'INSERT INTO forum_topics (course_id, author_user_id, title, body, client_request_id, created_at, updated_at, last_activity_at) VALUES ($1, $2, $3, $4, $5, $6, $6, $6) RETURNING id',
            [w.courses.A.id, lurker, 'Duda', 'Una pregunta.', randomUUID(), at],
          );
          ids.topic = topic!.id;
        },
      ],
      ['forum topic edited', (at) => sql('UPDATE forum_topics SET edited_at = $1 WHERE id = $2', [at, ids.topic])],
      [
        'forum reply',
        (at) => reply(lurker, 'Respuesta.', at),
      ],
      ['forum reply edited', (at) => sql('UPDATE forum_posts SET edited_at = $1 WHERE topic_id = $2', [at, ids.topic])],
      [
        'course message',
        async (at) => {
          const [conversation] = await sql<{ id: string }>("INSERT INTO conversations (kind, course_id) VALUES ('course', $1) RETURNING id", [w.courses.A.id]);
          ids.conversation = conversation!.id;
          await sql('INSERT INTO messages (conversation_id, sender_user_id, body, created_at) VALUES ($1, $2, $3, $4)', [ids.conversation, lurker, 'Hola.', at]);
        },
      ],
      ['conversation read', (at) => sql('INSERT INTO conversation_reads (conversation_id, user_id, last_read_seq, updated_at) VALUES ($1, $2, 1, $3)', [ids.conversation, lurker, at])],
      [
        'announcement read',
        async (at) => {
          const [announcement] = await sql<{ id: string }>(
            "INSERT INTO announcements (scope, course_id, title, body, status, publish_at, created_by_user_id, updated_by_user_id) VALUES ('course', $1, 'Aviso', 'Texto.', 'published', $2, $3, $3) RETURNING id",
            [w.courses.A.id, ago(40), w.userId('instructor')],
          );
          await sql('INSERT INTO announcement_reads (announcement_id, user_id, read_at) VALUES ($1, $2, $3)', [announcement!.id, lurker, at]);
        },
      ],
      [
        'tutor question',
        (at) =>
          sql("INSERT INTO tutor_usage (course_id, user_id, enrollment_id, kind, language, provider_mode, outcome, source_activity_ids, created_at) VALUES ($1, $2, $3, 'message', 'es', 'mock', 'grounded', '{}', $4)", [
            w.courses.A.id, lurker, enrollment, at,
          ]),
      ],
    ];
    for (const [index, [label, step]] of steps.entries()) {
      const at = ago(30 - index * 2);
      await step(at);
      assert.equal(await last(), at.toISOString(), label);
    }
    // A time-limited attempt closed by the server: its start counts, not its automatic submission.
    await sql(
      `INSERT INTO quiz_attempts (course_id, activity_id, user_id, enrollment_id, attempt_number, attempt_limit, quiz_version_approved_at, max_score, status, started_at, deadline_at, submitted_at, score, graded_at, closed_by_time_limit)
       VALUES ($1, $2, $3, $4, 2, 3, $5, 7, 'submitted', $5, $6, $6, 0, $6, true)`,
      [w.courses.A.id, ids.quiz, lurker, enrollment, ago(2), ago(1)],
    );
    assert.equal(await last(), ago(2).toISOString(), 'started_at of the closed attempt, not its automatic submission');
    // Someone else's activity never counts for the student; a future timestamp never counts at all.
    await reply(users.classmate!, 'Otra.', ago(0.5));
    await sql('UPDATE forum_posts SET edited_at = $1 WHERE topic_id = $2 AND author_user_id = $3', [ahead(1), ids.topic, lurker]);
    assert.equal(await last(), ago(2).toISOString());
  });

  it('inactivity only while the course runs; the pace follows the course dates', async () => {
    try {
      current = new Date('2026-12-20T15:00:00.000Z'); // after the term ended
      const ended = await report();
      assert.deepEqual([ended.course.running, ended.course.notRunningReason, ended.course.expectedPercent], [false, 'ended', 100]);
      assert.ok(ended.items.every((i) => !types(i).includes('inactivity')));
      const student = ended.items.find((i) => i.student.id === users.student)!;
      assert.ok(types(student).includes('behind_schedule'), '37 % done, 100 % expected');
      current = new Date('2026-08-10T15:00:00.000Z'); // before it started
      const early = await report();
      assert.deepEqual([early.course.running, early.course.notRunningReason, early.course.startsOn, early.course.expectedPercent], [false, 'not_started', '2026-08-17', 0]);
      assert.ok(early.items.every((i) => !types(i).includes('inactivity') && !types(i).includes('behind_schedule')));
      current = NOW;
      await sql("UPDATE courses SET status = 'draft' WHERE id = $1", [w.courses.A.id]);
      const draft = await report();
      assert.deepEqual([draft.course.running, draft.course.notRunningReason], [false, 'not_published'], 'a draft course is not running');
      await sql("UPDATE courses SET status = 'archived' WHERE id = $1", [w.courses.A.id]);
      assert.equal((await report()).course.notRunningReason, 'archived');
      assert.ok(draft.items.every((i) => !types(i).includes('inactivity')));
    } finally {
      current = NOW;
      await sql("UPDATE courses SET status = 'published' WHERE id = $1", [w.courses.A.id]);
    }
  });

  it('authorization: teaching staff and administrators read; only instructors and administrators change thresholds', async () => {
    const reads = [`${A()}/at-risk`, `${A()}/at-risk/thresholds`, `${A()}/at-risk/export.csv`];
    const readers: Person[] = ['admin', 'instructor', 'assistant'];
    for (const url of reads) {
      for (const who of readers) assert.equal((await w.call(who, 'GET', url)).statusCode, 200, `${who} ${url}`);
      for (const who of ['designer', 'student', 'classmate'] as const) expectProblem(await w.call(who, 'GET', url), 403, 'FORBIDDEN');
      for (const who of ['outsider', 'instructorB', 'designerB', 'assistantB', 'studentB'] as const) expectProblem(await w.call(who, 'GET', url), 404, 'NOT_FOUND');
      expectProblem(await w.call(null, 'GET', url), 401, 'UNAUTHENTICATED');
    }
    const put = (who: Person | null, options: { csrf?: string | null } = {}) => w.call(who, 'PUT', `${A()}/at-risk/thresholds`, { payload: DEFAULTS, ...options });
    for (const who of ['admin', 'instructor'] as const) assert.equal((await put(who)).statusCode, 200, who);
    for (const who of ['assistant', 'designer', 'student'] as const) expectProblem(await put(who), 403, 'FORBIDDEN');
    for (const who of ['outsider', 'instructorB', 'studentB'] as const) expectProblem(await put(who), 404, 'NOT_FOUND');
    expectProblem(await put(null), 401, 'UNAUTHENTICATED');
    expectProblem(await put('instructor', { csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    // Another course's report is its own: course B lists only its student.
    const b = await w.ok<Report>('instructorB', 'GET', `/courses/${w.courses.B.id}/at-risk`, 200);
    assert.deepEqual(b.items.map((i) => i.student.id), [w.userId('studentB')]);
  });

  it('thresholds: strict validation with field errors, stored per course, audited', async () => {
    const invalid: Array<[Record<string, unknown>, string]> = [
      [{ ...DEFAULTS, lowGradePercent: 0 }, '/body/lowGradePercent'],
      [{ ...DEFAULTS, lowGradePercent: 101 }, '/body/lowGradePercent'],
      [{ ...DEFAULTS, minReleasedGrades: 51 }, '/body/minReleasedGrades'],
      [{ ...DEFAULTS, inactivityDays: 181 }, '/body/inactivityDays'],
      [{ ...DEFAULTS, inactivityDays: 1.5 }, '/body/inactivityDays'],
      [{ ...DEFAULTS, paceGapPoints: -1 }, '/body/paceGapPoints'],
      [{ ...DEFAULTS, missingWorkHigh: 'dos' }, '/body/missingWorkHigh'],
      [{ ...DEFAULTS, missingWorkHigh: 0 }, '/body/missingWorkHigh'],
    ];
    for (const [payload, field] of invalid) {
      const problem = expectProblem(await w.call('instructor', 'PUT', `${A()}/at-risk/thresholds`, { payload }), 400, 'VALIDATION_ERROR');
      const errors = (problem as { errors?: Array<{ field: string }> }).errors ?? [];
      assert.ok(errors.some((e) => e.field === field), `${JSON.stringify(payload)}: ${JSON.stringify(errors)}`);
    }
    const { paceGapPoints: _omitted, ...incomplete } = DEFAULTS;
    expectProblem(await w.call('instructor', 'PUT', `${A()}/at-risk/thresholds`, { payload: incomplete }), 400, 'VALIDATION_ERROR');
    expectProblem(await w.call('instructor', 'PUT', `${A()}/at-risk/thresholds`, { payload: { ...DEFAULTS, courseId: w.courses.B.id } }), 400, 'VALIDATION_ERROR');

    const saved = await w.ok('instructor', 'PUT', `${A()}/at-risk/thresholds`, 200, { payload: { lowGradePercent: 70, minReleasedGrades: 3, inactivityDays: 14, paceGapPoints: 20, missingWorkHigh: 3 } });
    assert.deepEqual({ ...saved, updatedAt: undefined }, { lowGradePercent: 70, minReleasedGrades: 3, inactivityDays: 14, paceGapPoints: 20, missingWorkHigh: 3, isDefault: false, updatedAt: undefined });
    assert.deepEqual(await w.ok('assistant', 'GET', `${A()}/at-risk/thresholds`, 200), saved);
    assert.deepEqual((await w.ok('instructorB', 'GET', `/courses/${w.courses.B.id}/at-risk/thresholds`, 200)).isDefault, true, 'per course');
    const audit = await sql<{ actor_user_id: string; entity_type: string; entity_id: string; metadata: { before: unknown; after: unknown } }>(
      "SELECT actor_user_id, entity_type, entity_id, metadata FROM audit_log WHERE action = 'course_risk_thresholds.updated' ORDER BY created_at DESC LIMIT 1",
    );
    assert.deepEqual(
      { actor: audit[0]!.actor_user_id, type: audit[0]!.entity_type, id: audit[0]!.entity_id, after: audit[0]!.metadata.after },
      { actor: w.userId('instructor'), type: 'course', id: w.courses.A.id, after: { lowGradePercent: 70, minReleasedGrades: 3, inactivityDays: 14, paceGapPoints: 20, missingWorkHigh: 3 } },
    );
    assert.deepEqual(audit[0]!.metadata.before, DEFAULTS);
    await setThresholds({});
  });

  it('the CSV export matches the API (all active students, same order) and neutralizes formulas', async () => {
    const all = await report('instructor', '?limit=100');
    const res = await w.call('instructor', 'GET', `${A()}/at-risk/export.csv`);
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers['content-type']), /^text\/csv; charset=utf-8/);
    assert.match(String(res.headers['content-disposition']), /^attachment; filename="at-risk-AUTHZ-A\.csv"$/);
    assert.equal(res.headers['cache-control'], 'no-store');
    const [header, ...rows] = parseCsv(res.body);
    assert.deepEqual(header, ['student_id', 'student_email', 'student_name', 'risk_level', 'signals', 'reasons', 'missing_count', 'missing_assignments', 'released_average_percent', 'released_grades', 'completion_percent', 'last_activity_at', 'days_inactive']);
    assert.equal(rows.length, all.items.length);
    rows.forEach((row, index) => {
      const api = all.items[index]!;
      const fullName = `${api.student.givenName} ${api.student.familyName}`;
      assert.deepEqual(row, [
        api.student.id,
        api.student.email,
        /^[=+\-@]/.test(fullName) ? `'${fullName}` : fullName,
        api.level,
        api.signals.map((s) => s.type).join('; '),
        api.signals.map((s) => s.reason).join('; '),
        String(api.missingCount),
        api.missingAssignments.map((m) => m.title).join('; '),
        api.releasedAverage === null ? '' : String(api.releasedAverage),
        String(api.releasedGrades),
        api.completionPercent === null ? '' : String(api.completionPercent),
        api.lastActivityAt ?? '',
        String(api.daysInactive),
      ]);
    });
    const name = (key: string) => rows.find((row) => row[0] === users[key])![2];
    assert.equal(name('f1'), `'=HYPERLINK("http://x") Uno`);
    assert.equal(name('f2'), "'+51 999 Dos");
    assert.equal(name('f3'), "'-2+3 Tres");
    assert.equal(name('f4'), "'@SUM(A1) Cuatro");
    assert.ok(!res.body.includes(PEOPLE.designer) && !res.body.includes(users.leaver!), 'no staff, no inactive enrollment');
    // An assignment title is neutralized too.
    await sql("UPDATE activities SET approved_title = '=cmd|calc' WHERE id = $1", [ids.e1]);
    const again = parseCsv((await w.call('instructor', 'GET', `${A()}/at-risk/export.csv`)).body);
    assert.equal(again.find((row) => row[0] === users.student)![7], "'=cmd|calc");
    await sql("UPDATE activities SET approved_title = 'Ensayo 1' WHERE id = $1", [ids.e1]);
    const audit = await sql<{ metadata: { after: unknown } }>("SELECT metadata FROM audit_log WHERE action = 'course_risk.exported' ORDER BY created_at DESC LIMIT 1");
    assert.deepEqual(audit[0]!.metadata.after, { students: 7, high: all.summary.high, medium: all.summary.medium });
  });

  it('AP-FIX-02: the CSV gives the reasons in the requester\u2019s language (EN default, ES); headers, levels and signal types stay the same', async () => {
    const csv = async (query: string) => parseCsv((await w.call('instructor', 'GET', `${A()}/at-risk/export.csv${query}`)).body);
    const en = await csv('');
    assert.deepEqual(await csv('?language=en'), en, 'English is the default and is unchanged');
    const es = await csv('?language=es');
    assert.deepEqual(es[0], en[0], 'stable column headers (machine names) in both languages');
    const all = await report('instructor', '?limit=100');
    const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
    const spanish = (s: Signal) => {
      switch (s.type) {
        case 'missing_work':
          return `${plural(s.missingCount as number, 'tarea vencida', 'tareas vencidas')} sin entrega`;
        case 'low_performance':
          return `Promedio de calificaciones publicadas ${s.averagePercent} % por debajo de ${s.thresholdPercent} % (${plural(s.releasedGrades as number, 'calificación publicada', 'calificaciones publicadas')})`;
        case 'inactivity':
          return s.lastActivityAt
            ? `Sin actividad en el curso desde hace ${plural(s.daysInactive as number, 'día', 'días')}`
            : `Sin actividad registrada en el curso en ${plural(s.daysInactive as number, 'día', 'días')}`;
        default:
          return `Completó ${s.completionPercent} % del curso; se esperaba alrededor de ${s.expectedPercent} % a la fecha (una brecha de ${s.gapPoints} puntos; se permiten hasta ${s.allowedGapPoints})`;
      }
    };
    let flagged = 0;
    for (const api of all.items) {
      const english = en.find((row) => row[0] === api.student.id)!;
      const row = es.find((row) => row[0] === api.student.id)!;
      // Only the reasons column differs; levels and signal types are codes.
      assert.deepEqual(row.filter((_, i) => i !== 5), english.filter((_, i) => i !== 5));
      assert.equal(row[5], api.signals.map(spanish).join('; '), api.student.email);
      if (api.signals.length) flagged += 1;
    }
    assert.ok(flagged >= 2, 'several flagged students are checked');
    expectProblem(await w.call('instructor', 'GET', `${A()}/at-risk/export.csv?language=fr`), 400, 'VALIDATION_ERROR');
  });

  it('sorts, filters by level and paginates like the progress list', async () => {
    const all = await report('instructor', '?limit=100');
    assert.deepEqual(all.items.map((i) => i.level), [...all.items.map((i) => i.level)].sort((a, b) => ['high', 'medium', 'none'].indexOf(a) - ['high', 'medium', 'none'].indexOf(b)), 'riskiest first');
    const high = await report('instructor', '?level=high&limit=100');
    assert.ok(high.items.length > 0 && high.items.every((i) => i.level === 'high'));
    assert.deepEqual(high.summary, all.summary, 'the summary counts every level');
    const none = await report('instructor', '?level=none&limit=100');
    assert.ok(none.items.every((i) => i.level === 'none'));
    assert.equal(high.items.length + (await report('instructor', '?level=medium&limit=100')).items.length + none.items.length, all.summary.total);
    const byMissing = await report('instructor', '?sort=missing&limit=100');
    assert.ok(byMissing.items.every((i, n, list) => n === 0 || list[n - 1]!.missingCount >= i.missingCount));
    const byCompletion = await report('instructor', '?sort=completion&order=desc&limit=100');
    const completions = byCompletion.items.map((i) => i.completionPercent ?? -1);
    assert.deepEqual(completions, [...completions].sort((a, b) => b - a));
    const byName = (await report('instructor', '?sort=name&limit=100')).items.map((i) => `${i.student.familyName} ${i.student.givenName}`);
    const collator = new Intl.Collator('es', { sensitivity: 'base' });
    assert.deepEqual(byName, [...byName].sort((a, b) => collator.compare(a, b)));
    // Pages of 2 add up to the whole list, in the same order, without repeats.
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Report = await report('instructor', `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      assert.ok(page.items.length <= 2);
      seen.push(...page.items.map((i) => i.student.id));
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(seen, all.items.map((i) => i.student.id));
    for (const bad of ['?level=low', '?sort=grade', '?order=up', '?limit=0', '?limit=101', '?cursor=x', '?extra=1']) {
      expectProblem(await w.call('instructor', 'GET', `${A()}/at-risk${bad}`), 400);
    }
  });

  // ---- AP-ANALYTICS-01 follow-up: late enrollees (enrollment start = enrollments.created_at) ----

  it('a student who enrolled after an assignment closed is not flagged for it, but is for one that closed later', async () => {
    await newStudent('newcomer', 'Nora', 'Ccori');
    const enrolledAt = (at: Date) => sql('UPDATE enrollments SET created_at = $1, activated_at = $1 WHERE id = $2', [at, ids['enrollment:newcomer']]);
    const missing = async () => (await item(users.newcomer!))!.missingAssignments.map((m) => m.title);
    // "Ensayo 4" closed 5 days ago, "Ensayo 1" 3 days ago. Enrolled one minute after "Ensayo 4" closed:
    await enrolledAt(new Date(ago(5).getTime() + 60_000));
    assert.deepEqual(await missing(), ['Ensayo 1'], 'not "Ensayo 4" (closed before the enrollment), but the later one');
    const row = (await item(users.newcomer!))!;
    assert.equal(row.missingCount, 1);
    assert.equal(row.signals.find((s) => s.type === 'missing_work')!.reason, '1 overdue assignment with no submission');
    // One minute before it closed: both.
    await enrolledAt(new Date(ago(5).getTime() - 60_000));
    assert.deepEqual(await missing(), ['Ensayo 4', 'Ensayo 1']);
  });

  it('the pace of a late enrollee is measured from their enrollment, not from the term start', async () => {
    // Enrolled 4 days ago (11 October in Lima): 4 of the 62 days to the term end have passed, so about 6 % is
    // expected (the course as a whole: 50 %). Nothing done yet: 6 points behind.
    await sql('UPDATE enrollments SET created_at = $1, activated_at = $1 WHERE id = $2', [ago(4), ids['enrollment:newcomer']]);
    try {
      await setThresholds({ paceGapPoints: 6 });
      const atBoundary = await report();
      assert.equal(atBoundary.course.expectedPercent, 50, 'the course pace is unchanged');
      const newcomer = atBoundary.items.find((i) => i.student.id === users.newcomer)!;
      assert.equal(newcomer.completionPercent, 0);
      assert.ok(!types(newcomer).includes('behind_schedule'), 'a 6-point gap is allowed');
      await setThresholds({ paceGapPoints: 5 });
      const behind = (await item(users.newcomer!))!.signals.find((s) => s.type === 'behind_schedule');
      assert.deepEqual(behind, {
        type: 'behind_schedule',
        reason: 'Completed 0% of the course; about 6% expected by now (a gap of 6 points; more than 5 allowed)',
        completionPercent: 0,
        expectedPercent: 6,
        gapPoints: 6,
        allowedGapPoints: 5,
      });
      // Students enrolled from the start keep the course pace (the student: 37 % done, 50 % expected).
      const student = (await item(users.student!))!.signals.find((s) => s.type === 'behind_schedule');
      assert.equal(student?.expectedPercent, 50);
    } finally {
      await setThresholds({});
    }
  });

  // ---- AP-FIX-02: a student whose enrollment was reactivated is measured from the latest (re)activation ----

  it('a reactivated student is measured from the reactivation (enrollments.activated_at), not from the first enrollment', async () => {
    await newStudent('rejoin', 'Rita', 'Mamani');
    const enrollment = ids['enrollment:rejoin']!;
    const url = `${A()}/enrollments/${enrollment}`;
    const dates = async () => {
      const [row] = await sql<{ created_at: string; activated_at: string }>('SELECT created_at, activated_at FROM enrollments WHERE id = $1', [enrollment]);
      return [new Date(row!.created_at).toISOString(), new Date(row!.activated_at).toISOString()];
    };
    try {
      // Enrolled 60 days ago, set inactive 40 days ago, reactivated 2 days ago (the API clock); nothing done since.
      current = ago(40);
      await w.ok('admin', 'PUT', url, 200, { payload: { status: 'inactive' } });
      assert.deepEqual(await dates(), [ago(60).toISOString(), ago(60).toISOString()], 'deactivating does not move it');
      current = ago(2);
      await w.ok('admin', 'PUT', url, 200, { payload: { status: 'active' } });
      assert.deepEqual(await dates(), [ago(60).toISOString(), ago(2).toISOString()]);
      current = ago(1);
      await w.ok('admin', 'PUT', url, 200, { payload: { status: 'active' } }); // already active: unchanged
      assert.deepEqual(await dates(), [ago(60).toISOString(), ago(2).toISOString()]);
    } finally {
      current = NOW;
    }
    const rejoin = (await item(users.rejoin!))!;
    assert.equal(rejoin.daysInactive, 2, 'inactivity counts from the reactivation');
    assert.ok(!types(rejoin).includes('inactivity'), 'two days is within the 7-day threshold');
    // "Ensayo 4" (5 days ago) and "Ensayo 1" (3 days ago) closed before the reactivation: not missing work.
    assert.deepEqual(rejoin.missingAssignments.map((m) => m.title), []);
    assert.deepEqual(types(rejoin), []);
    // A student who never left keeps the first enrollment as the start (the classmate's row is unchanged).
    const [classmate] = await sql<{ created_at: string; activated_at: string }>('SELECT created_at, activated_at FROM enrollments WHERE course_id = $1 AND user_id = $2', [w.courses.A.id, users.classmate]);
    assert.equal(new Date(classmate!.activated_at).toISOString(), new Date(classmate!.created_at).toISOString());
  });
});
