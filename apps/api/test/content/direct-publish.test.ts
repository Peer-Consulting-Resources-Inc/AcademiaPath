/**
 * AP-REBUILD-01 (phase A): content review off (the default) and on, against a temporary PostgreSQL database.
 *
 * - The display gap: a module PDF was two drafts (the document and the study content built from it), each needing its own
 *   approval, and students see a module only when both are live. With review on that still takes both; with review off
 *   the upload publishes both, and one click publishes whichever is missing.
 * - Uploads: published at once, `publish=false` keeps a draft, a file no study content can be built from never replaces
 *   the module's current document, a replaced document stays as a material.
 * - Publishing every kind of content, also items left in review; the same checks as an approval; who may.
 * - The setting: administrators only, CSRF, audited; the module documents' status for staff.
 * Skipped unless TEST_DATABASE_URL is set; synthetic data only. Tests run in order.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createWorld, COOKIE, expectProblem, expectStatus, type Person, type World } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';
import { makePdf, multipartBody } from '../helpers/documents.js';
import { syntheticHandbook } from '../helpers/study-pack-fixtures.js';

type Section = { id: string; title: string };
type Activity = { id: string; title: string; review: { status: string } | null; liveVersion: { title: string } | null; mainStudyDocument?: boolean };
type ModuleDocument = {
  activityId: string;
  title: string;
  fileName: string;
  state: string;
  pendingChanges: boolean;
  failure: { code: string } | null;
  visibleToStudents: boolean;
  hiddenBecause: string | null;
  counts: { sections: number; terms: number; flashcards: number; questions: number } | null;
};
type ModuleItem = { sectionId: string; main: ModuleDocument; refusedUpload: { activityId: string; title: string; failure: { code: string } } | null };
type StaffPack = { working: { revision: number; status: string } | null; live: { revision: number; status: string } | null };

const handbook = (seed: number) => syntheticHandbook({ pageCount: 8, seed }).pdf;
/** A PDF without a text layer (as a scan): no study content can be built from it. */
const uselessPdf = () => makePdf([[], []]);

describe('Publishing without a second person (AP-REBUILD-01)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  let course = '';
  let sections: Section[] = [];
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const audits = (action: string, entityId?: string) =>
    raw<{ actor_user_id: string; metadata: { before: Record<string, unknown> | null; after: Record<string, unknown> | null } }>(
      'SELECT actor_user_id, metadata FROM audit_log WHERE action = $1 AND ($2::uuid IS NULL OR entity_id = $2) ORDER BY created_at',
      [action, entityId ?? null],
    );
  const url = (activityId: string) => `/courses/${course}/activities/${activityId}`;
  const upload = async (who: Person, section: number, data: Buffer, fields: Record<string, string> = {}, filename = 'module.pdf') => {
    const current = w.sessionOf(who);
    const { payload, contentType } = multipartBody([...Object.entries(fields).map(([name, value]) => ({ name, value })), { name: 'file', filename, data }]);
    return w.app.inject({
      method: 'POST',
      url: `/api/v1/courses/${course}/sections/${sections[section]!.id}/documents`,
      payload,
      cookies: { [COOKIE]: current.token },
      headers: { 'content-type': contentType, 'x-csrf-token': current.csrfToken },
    });
  };
  const uploaded = async (...args: Parameters<typeof upload>) => {
    const detail = expectStatus(await upload(...args), 201) as { activityId: string; studyPack: { revision: number } | null };
    return { activity: await w.ok<Activity>('instructor', 'GET', url(detail.activityId), 200), studyPack: detail.studyPack };
  };
  const modules = async () => (await w.ok<{ items: ModuleItem[] }>('instructor', 'GET', `/courses/${course}/module-documents`, 200)).items;
  const moduleOf = async (section: number) => (await modules()).find((item) => item.sectionId === sections[section]!.id)!;
  const packOf = (activityId: string) => w.ok<StaffPack>('instructor', 'GET', `${url(activityId)}/study-pack`, 200);
  const setReview = (required: boolean) => w.ok('admin', 'PUT', '/content-review', 200, { payload: { required } });
  /** Whether the module reaches this person: the course home, the list the course's study pages use, and the reader. */
  const seen = async (activityId: string, who: Person = 'student') => {
    const home = await w.call(who, 'GET', `/courses/${course}/home`);
    const list = await w.ok<{ items: Array<{ activityId: string }> }>(who, 'GET', `/courses/${course}/study-packs/me`, 200);
    const reader = await w.call(who, 'GET', `${url(activityId)}/study-pack/student`);
    return { home: JSON.stringify(expectStatus(home, 200).packs ?? home.json()).includes(activityId), listed: list.items.some((item) => item.activityId === activityId), reader: reader.statusCode, pack: reader.json() };
  };
  const everywhere = { home: true, listed: true, reader: 200 };
  const nowhere = { home: false, listed: false, reader: 404 };
  const where = async (activityId: string, who: Person = 'student') => {
    const { home, listed, reader } = await seen(activityId, who);
    return { home, listed, reader };
  };

  before(async () => {
    w = await createWorld();
    const program = (await w.ok<{ items: Array<{ id: string }> }>('admin', 'GET', '/programs', 200)).items[0]!;
    const term = (await w.ok<{ items: Array<{ id: string }> }>('admin', 'GET', '/terms', 200)).items[0]!;
    const template = await w.ok('admin', 'POST', '/course-templates', 201, { payload: { code: 'PUB-1', programId: program.id, title: 'Módulos', sections: Array.from({ length: 6 }, (_, i) => ({ title: `Módulo ${i + 1}` })) } });
    course = (await w.ok('admin', 'POST', '/courses', 201, { payload: { programId: program.id, termId: term.id, templateId: template.templateId, code: 'PUB-A', status: 'published' } })).id;
    for (const [person, role] of [['instructor', 'instructor'], ['designer', 'design_team'], ['assistant', 'non_editing_instructor'], ['student', 'student']] as const) {
      await w.ok('admin', 'POST', `/courses/${course}/enrollments`, 201, { payload: { email: (await raw<{ email: string }>('SELECT email FROM users WHERE id = $1', [w.userId(person)]))[0]!.email, role } });
    }
    sections = (await w.ok<{ items: Section[] }>('admin', 'GET', `/courses/${course}/sections`, 200)).items;
  });
  after(async () => {
    await w?.close();
  });

  it('the setting: off by default, any signed-in person reads it, administrators change it with CSRF, audited once per change', async () => {
    for (const who of ['admin', 'instructor', 'student', 'outsider'] as const) assert.deepEqual(await w.ok(who, 'GET', '/content-review', 200), { required: false });
    expectStatus(await w.call(null, 'GET', '/content-review'), 401);
    const payload = { required: true };
    for (const who of ['instructor', 'designer', 'assistant', 'student'] as const) expectStatus(await w.call(who, 'PUT', '/content-review', { payload }), 403);
    expectStatus(await w.call(null, 'PUT', '/content-review', { payload }), 401);
    expectProblem(await w.call('admin', 'PUT', '/content-review', { payload, csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    expectStatus(await w.call('admin', 'PUT', '/content-review', { payload: { required: 'on' } }), 400);
    await setReview(true);
    await setReview(true);
    assert.deepEqual(await w.ok('instructor', 'GET', '/content-review', 200), { required: true });
    await setReview(false);
    assert.deepEqual((await audits('content_review.changed')).map((row) => [row.actor_user_id, row.metadata.before, row.metadata.after]), [
      [w.userId('admin'), { required: false }, { required: true }],
      [w.userId('admin'), { required: true }, { required: false }],
    ]);
  });

  it('the gap seen in the meeting: with review on, a module approved as a document only shows students nothing; both approvals are needed', async () => {
    await setReview(true);
    const { activity } = await uploaded('instructor', 0, handbook(1), { title: 'Manual del módulo 1', publish: 'true' });
    assert.equal(activity.review!.status, 'draft', 'with review on, nothing is published by an upload');
    await w.ok('instructor', 'POST', `${url(activity.id)}/submit`, 200);
    await w.ok('designer', 'POST', `${url(activity.id)}/review`, 200, { payload: { decision: 'approve' } });
    assert.deepEqual({ ...(await where(activity.id)), home: false }, nowhere, 'the document was approved, its study content still a draft: no module anywhere');
    const { main } = await moduleOf(0);
    assert.deepEqual([main.state, main.visibleToStudents], ['draft', false], 'staff are told');
    expectProblem(await w.call('instructor', 'POST', `${url(activity.id)}/publish`), 409, 'CONTENT_REVIEW_REQUIRED');
    expectProblem(await w.call('instructor', 'POST', `${url(activity.id)}/study-pack/publish`), 409, 'CONTENT_REVIEW_REQUIRED');

    // Review off: one click publishes what is missing.
    await setReview(false);
    expectStatus(await w.call('instructor', 'POST', `${url(activity.id)}/publish`), 200);
    for (const who of ['student', 'instructor'] as const) assert.deepEqual(await where(activity.id, who), everywhere, `${who} sees the module`);
    assert.equal((await moduleOf(0)).main.state, 'published');
  });

  it('review off: uploading a module PDF is all it takes — content, key terms, flashcards, practice and mock exam reach students', async () => {
    const { activity, studyPack } = await uploaded('instructor', 1, handbook(2), { title: 'Manual del módulo 2' });
    assert.deepEqual([activity.review!.status, activity.liveVersion?.title, activity.mainStudyDocument, studyPack], ['approved', 'Manual del módulo 2', true, { revision: 1 }]);
    const { main } = await moduleOf(1);
    assert.deepEqual([main.activityId, main.fileName, main.state, main.pendingChanges, main.failure, main.visibleToStudents, main.hiddenBecause], [activity.id, 'module.pdf', 'published', false, null, true, null]);
    assert.ok(main.counts!.sections > 0 && main.counts!.terms > 0 && main.counts!.flashcards > 0 && main.counts!.questions > 0);

    assert.deepEqual(await where(activity.id), everywhere);
    const { pack } = await seen(activity.id);
    const [first] = pack.modules;
    assert.ok(first.sections.length && first.keyTermCount && first.flashcardCount && first.practiceTests.length, 'reading content, key terms, flashcards and practice');
    const { module } = await w.ok<{ module: { flashcards: unknown[]; keyTerms: unknown[] } }>('student', 'GET', `${url(activity.id)}/study-pack/student/modules/${first.id}`, 200);
    assert.deepEqual([module.flashcards.length, module.keyTerms.length], [first.flashcardCount, first.keyTermCount]);
    await w.ok('student', 'GET', `${url(activity.id)}/study-pack/student/me/flashcards?moduleId=${first.id}`, 200);
    for (const payload of [{ kind: 'practice', testId: first.practiceTests[0].id }, { kind: 'mock', mode: 'exam' }]) {
      const started = await w.call('student', 'POST', `${url(activity.id)}/study-pack/student/me/attempts`, { payload });
      assert.ok([200, 201].includes(started.statusCode), started.body);
    }
    assert.deepEqual(await where(activity.id, 'instructor'), everywhere, 'and staff previewing as a student');

    assert.deepEqual((await audits('activity.published', activity.id)).map((row) => row.actor_user_id), [w.userId('instructor')]);
    assert.deepEqual((await audits('study_pack.published', activity.id)).map((row) => row.metadata), [{ before: { revision: 1, status: 'draft', liveRevision: null }, after: { revision: 1, status: 'approved' } }]);
    assert.equal((await audits('activity.approved', activity.id)).length, 0, 'nobody approved it: it was published');
  });

  it('publish=false keeps a draft; publishing it later needs no second person and can be repeated', async () => {
    const { activity } = await uploaded('designer', 2, handbook(3), { title: 'Manual del módulo 3', publish: 'false' });
    assert.deepEqual([activity.review!.status, (await moduleOf(2)).main.state], ['draft', 'draft']);
    assert.equal((await where(activity.id)).reader, 404);
    for (const who of ['assistant', 'student'] as const) expectStatus(await w.call(who, 'POST', `${url(activity.id)}/publish`), 403);
    expectStatus(await w.call('outsider', 'POST', `${url(activity.id)}/publish`), 404);
    expectStatus(await w.call(null, 'POST', `${url(activity.id)}/publish`), 401);
    expectProblem(await w.call('designer', 'POST', `${url(activity.id)}/publish`, { csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    expectProblem(await upload('designer', 2, handbook(3), { publish: 'maybe' }), 400, 'VALIDATION_ERROR');
    for (let i = 0; i < 2; i += 1) assert.equal((await w.ok<Activity>('designer', 'POST', `${url(activity.id)}/publish`, 200)).review!.status, 'approved');
    assert.equal((await audits('activity.published', activity.id)).length, 1);
    assert.equal((await audits('study_pack.published', activity.id)).length, 1);
    assert.equal((await seen(activity.id)).reader, 200);
  });

  it('a better PDF replaces the module at once and the earlier one stays as a material; one that cannot be used never does', async () => {
    const first = (await moduleOf(1)).main.activityId;
    const refused = await uploaded('instructor', 1, uselessPdf(), { title: 'Escaneado sin texto', mainStudyDocument: 'true' }, 'scan.pdf');
    assert.deepEqual([refused.activity.mainStudyDocument, refused.activity.review!.status], [false, 'draft']);
    const kept = await moduleOf(1);
    assert.deepEqual([kept.main.activityId, kept.main.visibleToStudents, kept.refusedUpload?.activityId, kept.refusedUpload?.title], [first, true, refused.activity.id, 'Escaneado sin texto']);
    assert.equal(kept.refusedUpload!.failure.code, 'no_text');
    assert.equal((await seen(first)).reader, 200, 'students keep the module they had');
    expectProblem(await w.call('instructor', 'POST', `${url(refused.activity.id)}/document/main`), 422, 'STUDY_PACK_NOT_USABLE');

    const better = await uploaded('instructor', 1, handbook(4), { title: 'Manual corregido', mainStudyDocument: 'true' });
    const now = await moduleOf(1);
    assert.deepEqual([now.main.activityId, now.main.state, now.refusedUpload], [better.activity.id, 'published', null], 'a newer good upload settles the refused one');
    assert.deepEqual([(await seen(better.activity.id)).reader, (await seen(first)).reader], [200, 404]);
    assert.equal((await w.ok<Activity>('instructor', 'GET', url(first), 200)).mainStudyDocument, false);
    assert.equal(expectStatus(await w.call('student', 'GET', url(first)), 200).title, 'Manual del módulo 2', 'the earlier PDF is still there to download');

    // Choosing the earlier one again puts it back in front of students, in one step.
    await w.ok('instructor', 'POST', `${url(first)}/document/main`, 200);
    assert.deepEqual([(await moduleOf(1)).main.activityId, (await seen(first)).reader], [first, 200]);
  });

  it('a first PDF that cannot be used is the module’s document, unpublished, with the reason', async () => {
    const { activity } = await uploaded('instructor', 3, uselessPdf(), { title: 'Portada' });
    const { main } = await moduleOf(3);
    assert.deepEqual([main.activityId, main.state, main.visibleToStudents, main.counts], [activity.id, 'failed', false, null]);
    assert.equal(main.failure!.code, 'no_text');
    assert.equal(activity.review!.status, 'draft', 'nothing is published');
  });

  it('materials are published only when the upload asks for it, and get no study content', async () => {
    const draft = await uploaded('instructor', 2, handbook(5), { title: 'Lectura extra' });
    const live = await uploaded('instructor', 2, handbook(6), { title: 'Lectura publicada', publish: 'true' });
    assert.deepEqual([draft, live].map(({ activity }) => [activity.mainStudyDocument, activity.review!.status]), [[false, 'draft'], [false, 'approved']]);
    expectStatus(await w.call('student', 'GET', url(draft.activity.id)), 404);
    expectStatus(await w.call('student', 'GET', url(live.activity.id)), 200);
  });

  it('lessons, links, quizzes and assignments are published by their author, with the checks an approval makes', async () => {
    const add = (payload: object) => w.ok<Activity>('instructor', 'POST', `/courses/${course}/sections/${sections[4]!.id}/activities`, 201, { payload });
    const publish = (id: string) => w.call('instructor', 'POST', `${url(id)}/publish`);
    const page = await add({ type: 'page', title: 'Lección', body: 'Primer texto' });
    expectStatus(await publish(page.id), 200);
    assert.equal(expectStatus(await w.call('student', 'GET', url(page.id)), 200).content.body, 'Primer texto');
    // A change stays a draft until it is published again.
    await w.ok('instructor', 'PUT', url(page.id), 200, { payload: { title: 'Lección', body: 'Segundo texto' } });
    assert.equal(expectStatus(await w.call('student', 'GET', url(page.id)), 200).content.body, 'Primer texto');
    expectStatus(await publish(page.id), 200);
    assert.equal(expectStatus(await w.call('student', 'GET', url(page.id)), 200).content.body, 'Segundo texto');

    const quiz = await add({ type: 'quiz', title: 'Prueba', attemptLimit: 1 });
    expectProblem(await publish(quiz.id), 422, 'QUIZ_HAS_NO_QUESTIONS');
    const question = { type: 'true_false', prompt: '¿Verdadero?', points: 1, correctAnswer: true };
    await w.ok('instructor', 'POST', `${url(quiz.id)}/questions`, 201, { payload: question });
    expectStatus(await publish(quiz.id), 200);
    assert.equal(expectStatus(await w.call('student', 'GET', url(quiz.id)), 200).content.questionCount, 1);
    const [audit] = await audits('activity.published', quiz.id);
    assert.ok(!JSON.stringify(audit).includes('Verdadero'), 'no question or answer key in the audit log');

    const assignment = await add({ type: 'assignment', title: 'Tarea', instructions: 'Escribe.', dueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), rubric: [{ title: 'Contenido', maxPoints: 5 }] });
    expectStatus(await publish(assignment.id), 200);
    expectStatus(await w.call('student', 'GET', url(assignment.id)), 200);
  });

  it('items left in review when review is turned off: anyone who may edit publishes them, or edits them again', async () => {
    await setReview(true);
    const add = (title: string) => w.ok<Activity>('instructor', 'POST', `/courses/${course}/sections/${sections[4]!.id}/activities`, 201, { payload: { type: 'page', title, body: 'Texto' } });
    const [one, two, quiz] = [await add('En revisión 1'), await add('En revisión 2'), await w.ok<Activity>('instructor', 'POST', `/courses/${course}/sections/${sections[4]!.id}/activities`, 201, { payload: { type: 'quiz', title: 'En revisión 3', attemptLimit: 1 } })];
    const question = { type: 'true_false', prompt: '¿Sí?', points: 1, correctAnswer: true };
    await w.ok('instructor', 'POST', `${url(quiz.id)}/questions`, 201, { payload: question });
    for (const item of [one, two, quiz]) await w.ok('instructor', 'POST', `${url(item.id)}/submit`, 200);
    expectProblem(await w.call('instructor', 'PUT', url(two.id), { payload: { title: 'Otro', body: 'Otro' } }), 409, 'ACTIVITY_UNDER_REVIEW');
    expectProblem(await w.call('instructor', 'POST', `${url(quiz.id)}/questions`, { payload: question }), 409, 'ACTIVITY_UNDER_REVIEW');
    const pack = await uploaded('instructor', 5, handbook(7), { title: 'Manual del módulo 6' });
    await w.ok('instructor', 'POST', `${url(pack.activity.id)}/submit`, 200);
    await w.ok('instructor', 'POST', `${url(pack.activity.id)}/study-pack/submit`, 200);
    assert.equal((await moduleOf(5)).main.state, 'in_review');
    expectProblem(await w.call('instructor', 'POST', `${url(pack.activity.id)}/study-pack/build`), 409, 'INVALID_REVIEW_STATE');

    await setReview(false);
    // Its own author publishes it: no other person is needed.
    expectStatus(await w.call('instructor', 'POST', `${url(one.id)}/publish`), 200);
    expectStatus(await w.call('student', 'GET', url(one.id)), 200);
    assert.equal((await w.ok<Activity>('instructor', 'PUT', url(two.id), 200, { payload: { title: 'Otro', body: 'Otro' } })).review!.status, 'draft');
    await w.ok('instructor', 'POST', `${url(quiz.id)}/questions`, 201, { payload: question });
    assert.equal((await w.ok<Activity>('instructor', 'GET', url(quiz.id), 200)).review!.status, 'draft', 'a changed quiz is a draft again');
    expectStatus(await w.call('designer', 'POST', `${url(pack.activity.id)}/study-pack/publish`), 200);
    assert.deepEqual([(await seen(pack.activity.id)).reader, (await moduleOf(5)).main.state], [200, 'published'], 'one click on the study content publishes its document too');
  });

  it('published study content is edited as a draft while students keep it, then published again', async () => {
    const { activityId } = (await moduleOf(5)).main;
    expectProblem(await w.call('instructor', 'POST', `${url(activityId)}/study-pack/publish`), 409, 'INVALID_REVIEW_STATE');
    const opened = await w.ok<StaffPack>('instructor', 'POST', `${url(activityId)}/study-pack/draft`, 200);
    assert.deepEqual([opened.working?.status, opened.working?.revision, opened.live?.revision], ['draft', 2, 1]);
    assert.equal((await w.ok<StaffPack>('instructor', 'POST', `${url(activityId)}/study-pack/draft`, 200)).working?.revision, 2, 'the open draft is reused');
    assert.equal((await moduleOf(5)).main.pendingChanges, true);
    assert.equal((await seen(activityId)).reader, 200);
    await w.ok('instructor', 'POST', `${url(activityId)}/study-pack/publish`, 200);
    const after = await packOf(activityId);
    assert.deepEqual([after.working, after.live?.revision], [null, 2]);
    assert.equal((await moduleOf(5)).main.pendingChanges, false);
    assert.equal((await audits('study_pack.draft_opened', activityId)).length, 1);
    for (const path of ['draft', 'publish']) {
      for (const who of ['student', 'assistant'] as const) expectStatus(await w.call(who, 'POST', `${url(activityId)}/study-pack/${path}`), 403);
      expectStatus(await w.call(null, 'POST', `${url(activityId)}/study-pack/${path}`), 401);
      expectProblem(await w.call('instructor', 'POST', `${url(activityId)}/study-pack/${path}`, { csrf: null }), 403, 'CSRF_TOKEN_INVALID');
    }
  });

  it('building again and the administrators’ batches publish what they build; a document never published stays a draft', async () => {
    const { activityId } = (await moduleOf(5)).main;
    const rebuilt = expectStatus(await w.call('instructor', 'POST', `${url(activityId)}/study-pack/build`, { payload: {} }), 201) as StaffPack;
    assert.deepEqual([rebuilt.working, rebuilt.live?.revision], [null, 3]);
    const draft = await uploaded('instructor', 3, handbook(8), { title: 'Manual del módulo 4', mainStudyDocument: 'true', publish: 'false' });
    await raw('DELETE FROM study_packs WHERE activity_id = $1', [draft.activity.id]);
    const batch = await w.ok<{ processed: Array<{ activityId: string; outcome: string }> }>('admin', 'POST', '/study-packs/batches', 200, { payload: { mode: 'missing', courseId: course } });
    assert.deepEqual(batch.processed.map((item) => [item.activityId, item.outcome]), [[draft.activity.id, 'published']]);
    assert.equal((await w.ok<Activity>('instructor', 'GET', url(draft.activity.id), 200)).review!.status, 'draft');
    assert.equal((await seen(draft.activity.id)).reader, 404);
  });

  it('module documents: staff who may see unpublished content only, and why a published module is hidden', async () => {
    for (const who of ['admin', 'designer', 'assistant'] as const) assert.equal((await w.ok<{ items: ModuleItem[] }>(who, 'GET', `/courses/${course}/module-documents`, 200)).items.length, 5);
    expectStatus(await w.call('student', 'GET', `/courses/${course}/module-documents`), 403);
    expectStatus(await w.call('instructorB', 'GET', `/courses/${course}/module-documents`), 404);
    expectStatus(await w.call(null, 'GET', `/courses/${course}/module-documents`), 401);
    await raw('UPDATE sections SET is_visible = false WHERE id = $1', [sections[5]!.id]);
    const { main } = await moduleOf(5);
    assert.deepEqual([main.state, main.visibleToStudents, main.hiddenBecause], ['published', false, 'section_hidden']);
    await raw('UPDATE sections SET is_visible = true WHERE id = $1', [sections[5]!.id]);
  });
});
