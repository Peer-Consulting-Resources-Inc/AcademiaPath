/**
 * AP-RUBRIC-02: reusable rubric templates. Course templates belong to one course and are managed by whoever authors
 * assignments there (`content.edit`); shared templates are managed by administrators and applied by any assignment
 * author in any course. Applying a template copies its criteria and levels into the assignment's draft with new ids;
 * the template's validation is the assignment rubric's (AP-RUBRIC-01), reused. Against a temporary PostgreSQL database
 * with the shared five-role world (skipped unless TEST_DATABASE_URL is set). Tests run in order. Synthetic data only.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { rubricInputSchema } from '../../src/routes/activity-schemas.js';
import { rubricTemplateInputSchema } from '../../src/routes/rubric-template-schemas.js';
import { testServerUrl } from '../helpers/database.js';
import { createWorld, expectProblem, IN_A, ROLES, type Person, type Role, type World } from '../helpers/authz.js';

type Level = { id: string; title: string; description: string | null; points: number };
type Criterion = { id: string; title: string; description: string | null; maxPoints: number; levels: Level[] };
type Template = { id: string; scope: 'course' | 'shared'; courseId: string | null; title: string; description: string | null; criteria: Criterion[] };

const CRITERIA = [
  {
    title: 'Contenido',
    description: 'Ideas correctas y completas',
    maxPoints: 5,
    levels: [
      { title: 'Excelente', description: 'Completo y sustentado', points: 5 },
      { title: 'Suficiente', points: 3 },
      { title: 'Insuficiente', points: 0 },
    ],
  },
  { title: 'Redacción', maxPoints: 3 },
];
const shape = (criteria: Criterion[]) => criteria.map((c) => [c.title, c.description, c.maxPoints, c.levels.map((l) => [l.title, l.description, l.points])]);
const EXPECTED = [
  ['Contenido', 'Ideas correctas y completas', 5, [['Excelente', 'Completo y sustentado', 5], ['Suficiente', null, 3], ['Insuficiente', null, 0]]],
  ['Redacción', null, 3, []],
];
const idsOf = (criteria: Criterion[]) => criteria.flatMap((c) => [c.id, ...c.levels.map((l) => l.id)]);

describe('rubric template validation is the assignment rubric validation', () => {
  it('the template criteria schema is the assignment rubric schema itself', () => {
    assert.equal(rubricTemplateInputSchema.properties.criteria, rubricInputSchema);
  });
});

describe('rubric templates (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  const ids: Record<string, string> = {};
  const id = (key: string) => {
    assert.ok(ids[key], `missing fixture ${key}`);
    return ids[key]!;
  };
  const A = () => `/courses/${w.courses.A.id}`;
  const B = () => `/courses/${w.courses.B.id}`;
  const courseTemplates = (course = A()) => `${course}/rubric-templates`;
  const apply = (activityId: string, course: 'A' | 'B' = 'A') => `${w.activityUrl(course, activityId)}/rubric-template`;
  const roleOf = (who: Person) => (Object.keys(IN_A) as Role[]).find((role) => IN_A[role] === who);
  /** Everyone: anonymous, unenrolled, another course's student and staff, and the five roles of course A. */
  const callers: Array<Person | null> = [null, 'outsider', 'studentB', 'instructorB', 'designerB', ...ROLES.map((role) => IN_A[role])];
  const roles = (administrator: number, design_team: number, instructor: number, non_editing_instructor: number, student: number) => ({ administrator, design_team, instructor, non_editing_instructor, student });
  /** Course A routes: no access to course A (another course, unenrolled) is 404; anonymous 401. */
  const inA = (byRole: Record<Role, number>) => (who: Person | null) => (who === null ? 401 : roleOf(who) ? byRole[roleOf(who)!] : 404);
  const AUTHORS = roles(200, 200, 200, 403, 403);
  const raw = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await w.database.pool.query(sql, params)).rows as T[];
  const due = () => new Date(w.app.now().getTime() + 7 * 86_400_000).toISOString();
  const assignment = (title: string, rubric: unknown = [{ title: 'Original', maxPoints: 10 }]) => ({ type: 'assignment', title, instructions: `${title}: escribe.`, dueAt: due(), rubric });

  before(async () => {
    w = await createWorld({ contentReview: true });
  });
  after(async () => {
    await w?.close();
  });

  it('course templates: assignment authors create them; others cannot (non-editing instructors and students 403, other courses 404)', async () => {
    const created = (who: Person | null) => (who === null ? 401 : roleOf(who) ? { ...AUTHORS, administrator: 201, design_team: 201, instructor: 201 }[roleOf(who)!] : 404);
    for (const who of callers) {
      const res = await w.call(who, 'POST', courseTemplates(), { payload: { title: `Plantilla de ${who}`, description: 'Para ensayos', criteria: CRITERIA } });
      assert.equal(res.statusCode, created(who), `${who}: ${res.body}`);
      if (res.statusCode === 201) {
        const template = res.json() as Template;
        assert.deepEqual([template.scope, template.courseId], ['course', w.courses.A.id]);
        assert.deepEqual(shape(template.criteria), EXPECTED);
      }
    }
    const template = await w.ok<Template>('instructor', 'POST', courseTemplates(), 201, { payload: { title: 'Ensayo argumentativo', criteria: CRITERIA } });
    assert.equal(template.description, null);
    ids.courseTemplate = template.id;
    ids.otherCourseTemplate = (await w.ok<Template>('instructorB', 'POST', courseTemplates(B()), 201, { payload: { title: 'Plantilla del curso B', criteria: CRITERIA } })).id;
  });

  it('course templates: authors list, read, edit and delete them; students never see them', async () => {
    const list = inA(AUTHORS);
    for (const who of callers) {
      const res = await w.call(who, 'GET', courseTemplates());
      assert.equal(res.statusCode, list(who), `list as ${who}: ${res.body}`);
      if (res.statusCode === 200) assert.ok(!res.json().items.some((t: Template) => t.id === id('otherCourseTemplate')), 'never another course’s template');
      const one = await w.call(who, 'GET', `${courseTemplates()}/${id('courseTemplate')}`);
      assert.equal(one.statusCode, list(who), `read as ${who}: ${one.body}`);
      const edit = await w.call(who, 'PUT', `${courseTemplates()}/${id('courseTemplate')}`, { payload: { title: 'Ensayo argumentativo', criteria: CRITERIA } });
      assert.equal(edit.statusCode, list(who), `edit as ${who}: ${edit.body}`);
    }
    // Another course's template is not found through this course, whoever asks.
    for (const who of ['admin', 'instructor', 'designer'] as const) {
      for (const method of ['GET', 'PUT', 'DELETE'] as const) {
        const res = await w.call(who, method, `${courseTemplates()}/${id('otherCourseTemplate')}`, method === 'PUT' ? { payload: { title: 'x', criteria: CRITERIA } } : {});
        assert.equal(res.statusCode, 404, `${method} as ${who}`);
      }
    }
    for (const who of ['instructorB', 'designerB'] as const) {
      assert.equal((await w.call(who, 'GET', `${courseTemplates(B())}/${id('courseTemplate')}`)).statusCode, 404, `${who} reads course A's template through course B`);
    }
    // A non-editing instructor of course B uses no templates at all there.
    assert.equal((await w.call('assistantB', 'GET', `${courseTemplates(B())}/${id('courseTemplate')}`)).statusCode, 403);
    // Delete: authors only; a deleted template is gone.
    const doomed = await w.ok<Template>('designer', 'POST', courseTemplates(), 201, { payload: { title: 'Temporal', criteria: CRITERIA } });
    for (const who of [null, 'outsider', 'instructorB', 'assistant', 'student'] as const) {
      assert.equal((await w.call(who, 'DELETE', `${courseTemplates()}/${doomed.id}`)).statusCode, inA(AUTHORS)(who), `delete as ${who}`);
    }
    assert.equal((await w.call('designer', 'DELETE', `${courseTemplates()}/${doomed.id}`)).statusCode, 204);
    assert.equal((await w.call('designer', 'GET', `${courseTemplates()}/${doomed.id}`)).statusCode, 404);
    // CSRF is required on writes.
    expectProblem(await w.call('instructor', 'POST', courseTemplates(), { payload: { title: 'Sin token', criteria: CRITERIA }, csrf: null }), 403, 'CSRF_TOKEN_INVALID');
  });

  it('shared templates: only administrators create, edit, delete and list them; every assignment author sees them in a course', async () => {
    const adminOnly = (status: number) => (who: Person | null) => (who === null ? 401 : who === 'admin' ? status : 403);
    for (const who of callers) {
      const res = await w.call(who, 'POST', '/rubric-templates', { payload: { title: `Compartida ${who}`, criteria: CRITERIA } });
      assert.equal(res.statusCode, adminOnly(201)(who), `create as ${who}: ${res.body}`);
      assert.equal((await w.call(who, 'GET', '/rubric-templates')).statusCode, adminOnly(200)(who), `list as ${who}`);
    }
    const shared = await w.ok<Template>('admin', 'POST', '/rubric-templates', 201, { payload: { title: 'Rúbrica institucional', description: 'Para todos', criteria: CRITERIA } });
    assert.deepEqual([shared.scope, shared.courseId], ['shared', null]);
    ids.shared = shared.id;
    for (const who of callers) {
      const edit = await w.call(who, 'PUT', `/rubric-templates/${shared.id}`, { payload: { title: 'Rúbrica institucional', description: 'Para todos', criteria: CRITERIA } });
      assert.equal(edit.statusCode, adminOnly(200)(who), `edit as ${who}: ${edit.body}`);
      assert.equal((await w.call(who, 'GET', `/rubric-templates/${shared.id}`)).statusCode, adminOnly(200)(who), `read as ${who}`);
    }
    // Course authors see shared templates (read-only) next to the course's own.
    for (const [who, course] of [['instructor', A()], ['designer', A()], ['instructorB', B()], ['admin', B()]] as const) {
      const items = (await w.ok<{ items: Template[] }>(who, 'GET', courseTemplates(course), 200)).items;
      assert.ok(items.some((t) => t.id === shared.id && t.scope === 'shared'), `${who} sees the shared template`);
      assert.equal((await w.call(who, 'GET', `${courseTemplates(course)}/${shared.id}`)).statusCode, 200);
      // ...but cannot change it through the course.
      assert.equal((await w.call(who, 'PUT', `${courseTemplates(course)}/${shared.id}`, { payload: { title: 'x', criteria: CRITERIA } })).statusCode, 403, `${who} edits a shared template`);
      assert.equal((await w.call(who, 'DELETE', `${courseTemplates(course)}/${shared.id}`)).statusCode, 403);
    }
    for (const who of ['assistant', 'student'] as const) assert.equal((await w.call(who, 'GET', `${courseTemplates()}/${shared.id}`)).statusCode, 403);
    // The shared path never reaches a course template.
    assert.equal((await w.call('admin', 'GET', `/rubric-templates/${id('courseTemplate')}`)).statusCode, 404);
    assert.equal((await w.call('admin', 'PUT', `/rubric-templates/${id('courseTemplate')}`, { payload: { title: 'x', criteria: CRITERIA } })).statusCode, 404);
  });

  it('validation is the assignment rubric validation: the same inputs fail the same way (400 schema, 422 level rules)', async () => {
    const asTemplate = (criteria: unknown) => w.call('instructor', 'POST', courseTemplates(), { payload: { title: 'Prueba', criteria } });
    const asAssignment = (rubric: unknown) => w.call('instructor', 'POST', `${A()}/sections/${w.courses.A.sectionId}/activities`, { payload: assignment('Prueba', rubric) });
    const cases: unknown[] = [
      [],
      [{ title: 'C', maxPoints: 0 }],
      [{ title: 'C', maxPoints: 101 }],
      [{ title: '   ', maxPoints: 5 }],
      [{ title: 'C', maxPoints: 5, levels: [{ title: 'Único', points: 5 }] }],
      [{ title: 'C', maxPoints: 6, levels: Array.from({ length: 7 }, (_, i) => ({ title: `N${i}`, points: 6 - i })) }],
      [{ title: 'C', maxPoints: 5, levels: [{ title: 'x'.repeat(101), points: 5 }, { title: 'B', points: 0 }] }],
      [{ title: 'C', maxPoints: 5, levels: [{ id: '00000000-0000-4000-8000-000000000000', title: 'A', points: 5 }, { title: 'B', points: 0 }] }],
      [{ title: 'C', maxPoints: 5, levels: [{ title: 'A', points: 4 }, { title: 'B', points: 4 }] }],
      [{ title: 'C', maxPoints: 5, levels: [{ title: 'A', points: 6 }, { title: 'B', points: 0 }] }],
      [{ title: 'Ok', maxPoints: 2 }, { title: 'C', maxPoints: 5, levels: [{ title: 'A', points: 5 }, { title: 'B', points: 2 }, { title: 'C', points: 3 }] }],
      Array.from({ length: 21 }, (_, i) => ({ title: `C${i}`, maxPoints: 1 })),
    ];
    for (const criteria of cases) {
      const template = await asTemplate(criteria);
      const rubric = await asAssignment(criteria);
      assert.equal(template.statusCode, rubric.statusCode, `${JSON.stringify(criteria).slice(0, 80)}: ${template.body} vs ${rubric.body}`);
      assert.ok([400, 422].includes(template.statusCode), template.body);
      assert.equal(template.json().code, rubric.json().code);
      // The level rules come from the same model function: identical field errors (the activity schema is a oneOf, so
      // its 400 errors also list the other content types and are compared by status and code only).
      if (template.statusCode === 422) {
        const fields = (res: typeof template, from: string) => (res.json().errors ?? []).map((e: { field: string; code: string }) => [e.field.replace(from, '/body/RUBRIC'), e.code]);
        assert.deepEqual(fields(template, '/body/criteria'), fields(rubric, '/body/rubric'), JSON.stringify(criteria).slice(0, 80));
      }
    }
    // The template's own fields.
    expectProblem(await w.call('instructor', 'POST', courseTemplates(), { payload: { title: 'x'.repeat(201), criteria: CRITERIA } }), 400, 'VALIDATION_ERROR');
    expectProblem(await w.call('instructor', 'POST', courseTemplates(), { payload: { title: 'T', description: 'x'.repeat(1001), criteria: CRITERIA } }), 400, 'VALIDATION_ERROR');
    expectProblem(await w.call('instructor', 'POST', courseTemplates(), { payload: { title: 'T', criteria: CRITERIA, scope: 'shared' } }), 400, 'VALIDATION_ERROR');
    expectProblem(await w.call('admin', 'POST', '/rubric-templates', { payload: { title: 'T', criteria: CRITERIA, courseId: w.courses.A.id } }), 400, 'VALIDATION_ERROR');
  });

  it('applying copies the criteria and levels into the assignment draft with new ids, and the result still needs approval', async () => {
    const created = await w.createActivity('A', assignment('Ensayo final'));
    await w.approve('A', created.id);
    ids.essay = created.id;
    ids.submission = (await w.ok<{ id: string }>('student', 'POST', `${w.activityUrl('A', created.id)}/submissions`, 201, { payload: { body: 'Mi ensayo.' } })).id;
    const template = await w.ok<Template>('instructor', 'GET', `${courseTemplates()}/${id('courseTemplate')}`, 200);

    const status = inA(AUTHORS);
    for (const who of callers.filter((c) => c !== 'instructor')) {
      const res = await w.call(who, 'POST', apply(created.id), { payload: { templateId: template.id } });
      assert.equal(res.statusCode, status(who), `apply as ${who}: ${res.body}`);
      if (res.statusCode === 200) await w.ok('instructor', 'PUT', w.activityUrl('A', created.id), 200, { payload: { title: 'Ensayo final', instructions: 'Ensayo final: escribe.', dueAt: due(), rubric: [{ title: 'Original', maxPoints: 10 }] } });
    }
    const applied = await w.ok<{ content: { rubric: Criterion[]; totalPoints: number; instructions: string }; review: { status: string }; liveVersion: { content: { rubric: Criterion[] } } }>(
      'instructor', 'POST', apply(created.id), 200, { payload: { templateId: template.id } },
    );
    assert.deepEqual(shape(applied.content.rubric), EXPECTED, 'criteria and levels copied');
    assert.equal(applied.content.totalPoints, 8);
    assert.equal(applied.content.instructions, 'Ensayo final: escribe.', 'the rest of the assignment is kept');
    const templateIds = new Set(idsOf(template.criteria));
    assert.ok(idsOf(applied.content.rubric).every((value) => !templateIds.has(value)), 'every criterion and level gets a new id');
    assert.equal(applied.review.status, 'draft', 'the applied rubric goes through review again');
    assert.deepEqual(shape(applied.liveVersion.content.rubric), [['Original', null, 10, []]], 'students keep the approved rubric');
    assert.deepEqual(shape((await w.ok<{ content: { rubric: Criterion[] } }>('student', 'GET', w.activityUrl('A', created.id), 200)).content.rubric), [['Original', null, 10, []]]);
    await w.approve('A', created.id);
    const live = (await w.ok<{ content: { rubric: Criterion[] } }>('student', 'GET', w.activityUrl('A', created.id), 200)).content.rubric;
    assert.deepEqual(shape(live), EXPECTED);

    // Shared templates are applied the same way, in any course.
    const inB = await w.createActivity('B', assignment('Ensayo B'));
    const fromShared = await w.ok<{ content: { rubric: Criterion[] } }>('instructorB', 'POST', apply(inB.id, 'B'), 200, { payload: { templateId: id('shared') } });
    assert.deepEqual(shape(fromShared.content.rubric), EXPECTED);
    // ...but never another course's template, and only onto assignments.
    assert.equal((await w.call('instructorB', 'POST', apply(inB.id, 'B'), { payload: { templateId: template.id } })).statusCode, 404);
    const page = await w.page('A', 'Lectura', 'Texto de la lectura.');
    expectProblem(await w.call('instructor', 'POST', apply(page), { payload: { templateId: template.id } }), 422, 'RUBRIC_TEMPLATE_NOT_APPLICABLE');
    expectProblem(await w.call('instructor', 'POST', apply(created.id), { payload: { templateId: template.id, extra: 1 } }), 400, 'VALIDATION_ERROR');
    assert.equal((await w.call('instructor', 'POST', apply(created.id), { payload: { templateId: '00000000-0000-4000-8000-000000000000' } })).statusCode, 404);
    // Not while the assignment waits for review.
    await w.ok('instructor', 'POST', apply(created.id), 200, { payload: { templateId: template.id } });
    await w.ok('instructor', 'POST', `${w.activityUrl('A', created.id)}/submit`, 200);
    expectProblem(await w.call('instructor', 'POST', apply(created.id), { payload: { templateId: template.id } }), 409, 'ACTIVITY_UNDER_REVIEW');
    await w.ok('designer', 'POST', `${w.activityUrl('A', created.id)}/review`, 200, { payload: { decision: 'approve' } });
  });

  it('editing or deleting the template afterwards changes no assignment and no submission', async () => {
    const before = await raw<{ config: unknown; approved_config: unknown }>('SELECT config, approved_config FROM activities WHERE id = $1', [id('essay')]);
    const snapshot = await raw<{ rubric: unknown }>('SELECT rubric FROM assignment_submissions WHERE id = $1', [id('submission')]);
    await w.ok('instructor', 'PUT', `${courseTemplates()}/${id('courseTemplate')}`, 200, { payload: { title: 'Cambiada', criteria: [{ title: 'Otra cosa', maxPoints: 1 }] } });
    assert.deepEqual(await raw('SELECT config, approved_config FROM activities WHERE id = $1', [id('essay')]), before);
    await w.ok('instructor', 'DELETE', `${courseTemplates()}/${id('courseTemplate')}`, 204);
    assert.deepEqual(await raw('SELECT config, approved_config FROM activities WHERE id = $1', [id('essay')]), before);
    assert.deepEqual(await raw('SELECT rubric FROM assignment_submissions WHERE id = $1', [id('submission')]), snapshot);
    assert.deepEqual((snapshot[0]!.rubric as Criterion[]).map((c) => c.title), ['Original'], 'the submission keeps the rubric it was submitted against');
  });

  it('a stored template that breaks the rubric rules is refused when applied (it is validated again)', async () => {
    const template = await w.ok<Template>('instructor', 'POST', courseTemplates(), 201, { payload: { title: 'Para corromper', criteria: CRITERIA } });
    // Planted directly: levels that are not strictly descending.
    await raw(`UPDATE rubric_templates SET criteria = jsonb_set(criteria, '{0,levels,1,points}', '5') WHERE id = $1`, [template.id]);
    const target = await w.createActivity('A', assignment('Destino'));
    const res = await w.call('instructor', 'POST', apply(target.id), { payload: { templateId: template.id } });
    expectProblem(res, 422, 'INVALID_RUBRIC_LEVELS');
    assert.deepEqual(res.json().errors, [{ field: '/template/criteria/0/levels/1/points', code: 'levels_not_descending' }]);
    const unchanged = await w.ok<{ content: { rubric: Criterion[] } }>('instructor', 'GET', w.activityUrl('A', target.id), 200);
    assert.deepEqual(shape(unchanged.content.rubric), [['Original', null, 10, []]]);
  });

  it('every change to a template is audited (scope, course, title and criterion count)', async () => {
    const rows = await raw<{ action: string; entity_type: string; entity_id: string; metadata: { before: unknown; after: unknown } }>(
      "SELECT action, entity_type, entity_id, metadata FROM audit_log WHERE action LIKE 'rubric_template.%' ORDER BY created_at",
    );
    const actions = new Set(rows.map((r) => r.action));
    assert.deepEqual([...actions].sort(), ['rubric_template.created', 'rubric_template.deleted', 'rubric_template.updated']);
    assert.ok(rows.every((r) => r.entity_type === 'rubric_template'));
    const deleted = rows.find((r) => r.action === 'rubric_template.deleted' && r.entity_id === id('courseTemplate'))!;
    assert.deepEqual(deleted.metadata.before, { scope: 'course', courseId: w.courses.A.id, title: 'Cambiada', criteria: 1 });
    assert.equal(deleted.metadata.after, null);
    const sharedCreated = rows.find((r) => r.action === 'rubric_template.created' && r.entity_id === id('shared'))!;
    assert.deepEqual(sharedCreated.metadata.after, { scope: 'shared', courseId: null, title: 'Rúbrica institucional', criteria: 2 });
  });
});
