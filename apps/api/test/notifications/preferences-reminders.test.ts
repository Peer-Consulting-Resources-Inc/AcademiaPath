/**
 * AP-NOTIF-01: notification preferences (per user, type and channel; `email` since AP-MAIL-01) and deadline reminders
 * computed on read. Preferences belong to the caller only (`/me`); muting a type stops new notifications of that type
 * and of no other. A reminder is created when a student loads their notifications (the list or the unread count) for
 * each approved assignment of a published course they are enrolled in as a student, due within 24 hours and not yet
 * submitted, once per assignment. Skipped unless TEST_DATABASE_URL is set; synthetic users only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { testServerUrl } from '../helpers/database.js';
import { createWorld, expectProblem, expectStatus, IN_A, PEOPLE, ROLES, type Person, type World } from '../helpers/authz.js';

const TYPES = ['direct_message', 'course_message', 'announcement', 'grade_released', 'certificate_issued', 'forum_reply', 'forum_topic', 'deadline_reminder', 'recording_available', 'live_class', 'course_added'];
/** AP-MAIL-01: by email, every type but deadline reminders; on by default only for these. */
const EMAIL_ON = ['announcement', 'grade_released', 'live_class', 'course_added'];
const DEFAULTS = [
  ...TYPES.map((type) => ({ type, channel: 'in_app', enabled: true })),
  ...TYPES.filter((type) => type !== 'deadline_reminder').map((type) => ({ type, channel: 'email', enabled: EMAIL_ON.includes(type) })),
];
const HOUR = 3_600_000;
type Preference = { type: string; channel: string; enabled: boolean };

describe('AP-NOTIF-01 notification preferences and deadline reminders (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  const ids: Record<string, string> = {};
  const A = () => `/courses/${w.courses.A.id}`;
  const prefs = (who: Person) => w.call(who, 'GET', '/me/notification-preferences');
  const setPrefs = (who: Person, preferences: unknown, options: { csrf?: string | null } = {}) =>
    w.call(who, 'PUT', '/me/notification-preferences', { payload: { preferences } as object, ...options });
  const enabledMap = (body: { preferences: Preference[] }) => Object.fromEntries(body.preferences.map((p) => [`${p.type}/${p.channel}`, p.enabled]));
  const inApp = (body: { preferences: Preference[] }) => body.preferences.filter((p) => p.channel === 'in_app');
  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await w.database.pool.query(text, params)).rows as T[];
  const reminderRows = (userId: string) =>
    sql<{ id: string; entity_id: string; dedupe_key: string; read_at: Date | null; data: Record<string, string> }>(
      "SELECT id, entity_id, dedupe_key, read_at, data FROM notifications WHERE user_id = $1 AND type = 'deadline_reminder' ORDER BY entity_id",
      [userId],
    );
  const in_ = (hours: number) => new Date(w.app.now().getTime() + hours * HOUR).toISOString();
  /** An assignment due at the given time; approved unless asked otherwise. */
  const assignment = async (course: 'A' | 'B', title: string, dueAt: string, options: { approved?: boolean } = {}) => {
    const { id } = await w.createActivity(course, { type: 'assignment', title, instructions: `${title} instructions.`, dueAt, rubric: [{ title: 'Content', maxPoints: 5 }] });
    if (options.approved !== false) await w.approve(course, id);
    return id;
  };

  before(async () => {
    w = await createWorld();
  });

  after(async () => {
    await w?.close();
  });

  describe('preferences', () => {
    it('default: every type is on in the app; by email only the AP-MAIL-01 defaults (email off platform-wide), for each of the five roles', async () => {
      for (const role of ROLES) {
        const body = expectStatus(await prefs(IN_A[role]), 200);
        assert.deepEqual(body.channels, ['in_app', 'email'], role);
        assert.equal(body.emailAvailable, false, role);
        assert.deepEqual(body.preferences, DEFAULTS, role);
      }
    });

    it('no session is 401 for reading and writing; a write without the CSRF token is 403', async () => {
      expectProblem(await w.call(null, 'GET', '/me/notification-preferences'), 401, 'UNAUTHENTICATED');
      expectProblem(await w.call(null, 'PUT', '/me/notification-preferences', { payload: { preferences: [{ type: 'announcement', channel: 'in_app', enabled: false }] } }), 401, 'UNAUTHENTICATED');
      expectProblem(await setPrefs('student', [{ type: 'announcement', channel: 'in_app', enabled: false }], { csrf: null }), 403, 'CSRF_TOKEN_INVALID');
      assert.equal(enabledMap(expectStatus(await prefs('student'), 200))['announcement/in_app'], true, 'nothing changed');
    });

    it('a caller mutes and unmutes their own types; the response and later reads reflect it', async () => {
      const muted = expectStatus(await setPrefs('student', [{ type: 'announcement', channel: 'in_app', enabled: false }, { type: 'forum_topic', channel: 'in_app', enabled: false }]), 200);
      assert.equal(muted.preferences.length, DEFAULTS.length, 'the full list is returned');
      const map = enabledMap(muted);
      assert.deepEqual([map['announcement/in_app'], map['forum_topic/in_app'], map['grade_released/in_app']], [false, false, true]);
      assert.deepEqual(enabledMap(expectStatus(await prefs('student'), 200)), map);
      const restored = expectStatus(await setPrefs('student', [{ type: 'announcement', channel: 'in_app', enabled: true }, { type: 'forum_topic', channel: 'in_app', enabled: true }]), 200);
      assert.ok(inApp(restored).every((p: Preference) => p.enabled));
    });

    it('rejects unknown types and channels, extra fields, empty lists and duplicates (400), changing nothing', async () => {
      const invalid = [
        [{ type: 'sms_blast', channel: 'in_app', enabled: false }],
        [{ type: 'deadline_reminder', channel: 'email', enabled: true }],
        [{ type: 'announcement', channel: 'push', enabled: false }],
        [{ type: 'announcement', channel: 'in_app' }],
        [{ type: 'announcement', channel: 'in_app', enabled: 'no' }],
        [{ type: 'announcement', channel: 'in_app', enabled: false, userId: w.userId('classmate') }],
        [],
        [{ type: 'announcement', channel: 'in_app', enabled: false }, { type: 'announcement', channel: 'in_app', enabled: true }],
      ];
      for (const preferences of invalid) expectProblem(await setPrefs('student', preferences), 400, 'VALIDATION_ERROR');
      expectProblem(await w.call('student', 'PUT', '/me/notification-preferences', { payload: { preferences: [{ type: 'announcement', channel: 'in_app', enabled: false }], userId: w.userId('classmate') } }), 400, 'VALIDATION_ERROR');
      assert.deepEqual(expectStatus(await prefs('student'), 200).preferences, DEFAULTS, 'nothing was stored');
    });

    it("each person's preferences are their own: no request reads or changes someone else's", async () => {
      // Every role mutes a different type; nobody else's preferences change.
      const mine: Record<string, string> = {};
      for (const [index, role] of ROLES.entries()) {
        mine[role] = TYPES[index]!;
        expectStatus(await setPrefs(IN_A[role], [{ type: mine[role], channel: 'in_app', enabled: false }]), 200);
      }
      for (const role of ROLES) {
        const map = enabledMap(expectStatus(await prefs(IN_A[role]), 200));
        for (const type of TYPES) assert.equal(map[`${type}/in_app`], type !== mine[role], `${role} ${type}`);
      }
      // There is no way to address another person: an id in the query or body is refused, and no per-user route exists.
      const other = w.userId('classmate');
      expectProblem(await w.call('student', 'GET', `/me/notification-preferences?userId=${other}`), 400, 'VALIDATION_ERROR');
      for (const who of ['student', 'admin'] as const) {
        expectProblem(await w.call(who, 'GET', `/users/${other}/notification-preferences`), 404, 'NOT_FOUND');
        expectProblem(await w.call(who, 'PUT', `/users/${other}/notification-preferences`, { payload: { preferences: [{ type: 'announcement', channel: 'in_app', enabled: false }] } }), 404, 'NOT_FOUND');
      }
      assert.deepEqual(expectStatus(await prefs('classmate'), 200).preferences, DEFAULTS, "the classmate's preferences are untouched");
      for (const role of ROLES) expectStatus(await setPrefs(IN_A[role], [{ type: mine[role]!, channel: 'in_app', enabled: true }]), 200);
    });
  });

  describe('muting', () => {
    const notificationsOf = async (who: Person) => (await w.ok<{ items: Array<{ type: string; data: Record<string, string> }> }>(who, 'GET', '/me/notifications?limit=50', 200)).items;
    const announce = async (title: string) => {
      const created = await w.ok<{ id: string }>('instructor', 'POST', `${A()}/announcements`, 201, { payload: { title, body: `${title} body.` } });
      await w.ok('instructor', 'POST', `/announcements/${created.id}/publish`, 200, { payload: { publishAt: null } });
    };

    it('a muted type is not created for that person; other people and other types are unaffected', async () => {
      expectStatus(await setPrefs('student', [{ type: 'announcement', channel: 'in_app', enabled: false }]), 200);
      await announce('Muted announcement');
      const conversation = await w.ok<{ id: string }>('instructor', 'POST', `${A()}/conversations`, 201, { payload: { recipientUserId: w.userId('student') } });
      await w.ok('instructor', 'POST', `/conversations/${conversation.id}/messages`, 201, { payload: { body: 'Hello', clientMessageId: w.newId() } });
      const student = await notificationsOf('student');
      assert.ok(!student.some((n) => n.type === 'announcement'), 'the muted type was not created');
      assert.ok(student.some((n) => n.type === 'direct_message'), 'another type still arrives');
      assert.ok((await notificationsOf('classmate')).some((n) => n.type === 'announcement' && n.data.title === 'Muted announcement'), 'others still get it');
      assert.equal((await sql("SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND type = 'announcement'", [w.userId('student')]))[0]!.n, 0);
    });

    it('after unmuting, new notifications of that type arrive again', async () => {
      expectStatus(await setPrefs('student', [{ type: 'announcement', channel: 'in_app', enabled: true }]), 200);
      await announce('Unmuted announcement');
      assert.ok((await notificationsOf('student')).some((n) => n.type === 'announcement' && n.data.title === 'Unmuted announcement'));
    });
  });

  describe('deadline reminders (computed on read)', () => {
    before(async () => {
      ids.soon = await assignment('A', 'Due in two hours', in_(2));
      ids.dayEdge = await assignment('A', 'Due in 23 hours', in_(23));
      ids.beyond = await assignment('A', 'Due in 25 hours', in_(25));
      ids.past = await assignment('A', 'Already past due', in_(-1));
      ids.draft = await assignment('A', 'Draft assignment', in_(2), { approved: false });
      ids.submitted = await assignment('A', 'Already submitted', in_(3));
      await w.ok('student', 'POST', `${w.activityUrl('A', ids.submitted)}/submissions`, 201, { payload: { body: 'Done.' } });
      ids.renamed = await assignment('A', 'Approved essay title', in_(4));
      await w.ok('instructor', 'PUT', w.activityUrl('A', ids.renamed), 200, {
        payload: { title: 'UNAPPROVED-WORKING-TITLE', instructions: 'Changed.', dueAt: in_(5), rubric: [{ title: 'Content', maxPoints: 5 }] },
      });
      ids.otherCourse = await assignment('B', 'Course B assignment', in_(2));
      // An unpublished course C: approved assignment due soon, the student enrolled.
      const programs = await w.ok<{ items: Array<{ id: string }> }>('admin', 'GET', '/programs', 200);
      const terms = await w.ok<{ items: Array<{ id: string }> }>('admin', 'GET', '/terms', 200);
      const templates = await w.ok<{ items: Array<{ id: string; templateId?: string }> }>('admin', 'GET', '/course-templates', 200);
      const template = templates.items[0]!;
      const courseC = await w.ok<{ id: string }>('admin', 'POST', '/courses', 201, {
        payload: { programId: programs.items[0]!.id, termId: terms.items[0]!.id, templateId: template.templateId ?? template.id, code: 'AUTHZ-C', status: 'draft' },
      });
      ids.courseC = courseC.id;
      for (const [person, role] of [['instructor', 'instructor'], ['designer', 'design_team'], ['student', 'student']] as const) {
        await w.ok('admin', 'POST', `/courses/${courseC.id}/enrollments`, 201, { payload: { email: PEOPLE[person], role } });
      }
      const section = (await w.ok<{ items: Array<{ id: string }> }>('admin', 'GET', `/courses/${courseC.id}/sections`, 200)).items[0]!.id;
      const draftCourseActivity = await w.ok<{ id: string }>('instructor', 'POST', `/courses/${courseC.id}/sections/${section}/activities`, 201, {
        payload: { type: 'assignment', title: 'Unpublished course assignment', instructions: 'x', dueAt: in_(2), rubric: [{ title: 'Content', maxPoints: 5 }] },
      });
      ids.unpublished = draftCourseActivity.id;
      await w.ok('instructor', 'POST', `/courses/${courseC.id}/activities/${ids.unpublished}/submit`, 200);
      await w.ok('designer', 'POST', `/courses/${courseC.id}/activities/${ids.unpublished}/review`, 200, { payload: { decision: 'approve' } });
    });

    it("loading the notification list creates one reminder per approved assignment due within 24 h that the student has not submitted", async () => {
      assert.equal((await reminderRows(w.userId('student'))).length, 0, 'nothing exists before the student opens notifications');
      const items = (await w.ok<{ items: Array<{ type: string; data: Record<string, string>; link: string; course: { id: string } | null; read: boolean }> }>('student', 'GET', '/me/notifications?limit=50', 200)).items;
      const reminders = items.filter((n) => n.type === 'deadline_reminder');
      assert.deepEqual(reminders.map((n) => n.data.activityTitle).sort(), ['Approved essay title', 'Due in 23 hours', 'Due in two hours']);
      const soon = reminders.find((n) => n.data.activityTitle === 'Due in two hours')!;
      assert.equal(soon.link, `${A()}/activities/${ids.soon}`);
      assert.equal(soon.course?.id, w.courses.A.id);
      assert.equal(soon.data.courseCode, 'AUTHZ-A');
      assert.ok(!Number.isNaN(Date.parse(soon.data.dueAt!)));
      assert.equal(soon.read, false);
    });

    it('uses the approved title and due date, never the working copy', async () => {
      const rows = await reminderRows(w.userId('student'));
      const renamed = rows.find((row) => row.entity_id === ids.renamed)!;
      assert.equal(renamed.data.activityTitle, 'Approved essay title');
      assert.ok(!JSON.stringify(rows).includes('UNAPPROVED'));
      assert.ok(Math.abs(Date.parse(renamed.data.dueAt!) - Date.parse(in_(4))) < 5 * 60_000, 'the approved due date, not the edited one');
    });

    it('none for submitted, unapproved, past-due, beyond-24 h, unpublished-course or other-course assignments', async () => {
      const reminded = new Set((await reminderRows(w.userId('student'))).map((row) => row.entity_id));
      for (const key of ['submitted', 'draft', 'past', 'beyond', 'unpublished', 'otherCourse']) assert.ok(!reminded.has(ids[key]!), key);
      assert.equal(reminded.size, 3);
    });

    it('repeated and concurrent reads (list and unread count) never duplicate a reminder, nor mark a read one unread', async () => {
      await Promise.all([
        ...Array.from({ length: 5 }, () => w.call('student', 'GET', '/me/notifications')),
        ...Array.from({ length: 5 }, () => w.call('student', 'GET', '/me/messaging/summary')),
      ]);
      const rows = await reminderRows(w.userId('student'));
      assert.equal(rows.length, 3);
      assert.equal(new Set(rows.map((row) => row.dedupe_key)).size, 3, 'one per assignment');
      assert.ok(rows.every((row) => row.dedupe_key === `deadline:${row.entity_id}`));
      await w.ok('student', 'POST', '/me/notifications/read-all', 200);
      await w.call('student', 'GET', '/me/notifications');
      await w.call('student', 'GET', '/me/messaging/summary');
      assert.ok((await reminderRows(w.userId('student'))).every((row) => row.read_at !== null), 'a read reminder stays read');
    });

    it('loading only the unread count creates them too (another student of the course)', async () => {
      assert.equal((await reminderRows(w.userId('classmate'))).length, 0);
      const summary = await w.ok<{ unreadNotifications: number }>('classmate', 'GET', '/me/messaging/summary', 200);
      const rows = await reminderRows(w.userId('classmate'));
      // The classmate submitted nothing: the submitted assignment is due soon for them too.
      assert.deepEqual(rows.map((row) => row.entity_id).sort(), [ids.soon, ids.dayEdge, ids.submitted, ids.renamed].sort());
      assert.ok(summary.unreadNotifications >= rows.length);
      const student = await w.ok<{ items: Array<{ id: string }> }>('student', 'GET', '/me/notifications?limit=50', 200);
      for (const row of rows) assert.ok(!student.items.some((item) => item.id === row.id), "never another student's reminder");
    });

    it('a student enrolled elsewhere gets only their own course; people without a student enrollment get none', async () => {
      await w.ok('studentB', 'GET', '/me/notifications', 200);
      assert.deepEqual((await reminderRows(w.userId('studentB'))).map((row) => row.entity_id), [ids.otherCourse]);
      for (const who of ['outsider', 'admin', 'instructor', 'designer', 'assistant'] as const) {
        await w.ok(who, 'GET', '/me/notifications', 200);
        await w.ok(who, 'GET', '/me/messaging/summary', 200);
        assert.equal((await reminderRows(w.userId(who))).length, 0, who);
      }
    });

    it('a student who muted deadline reminders gets none; after unmuting, the next read creates them', async () => {
      await sql("DELETE FROM notifications WHERE user_id = $1 AND type = 'deadline_reminder'", [w.userId('studentB')]);
      expectStatus(await setPrefs('studentB', [{ type: 'deadline_reminder', channel: 'in_app', enabled: false }]), 200);
      await w.ok('studentB', 'GET', '/me/notifications', 200);
      await w.ok('studentB', 'GET', '/me/messaging/summary', 200);
      assert.equal((await reminderRows(w.userId('studentB'))).length, 0);
      expectStatus(await setPrefs('studentB', [{ type: 'deadline_reminder', channel: 'in_app', enabled: true }]), 200);
      await w.ok('studentB', 'GET', '/me/notifications', 200);
      assert.equal((await reminderRows(w.userId('studentB'))).length, 1);
    });
  });
});
