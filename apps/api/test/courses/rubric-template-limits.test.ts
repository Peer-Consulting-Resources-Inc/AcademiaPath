/**
 * AP-FIX-01 item 4: at most 200 rubric templates per course and 200 shared templates. Creating one more (including
 * "Save as template", which uses the course route) is `409 RUBRIC_TEMPLATE_LIMIT` and stores nothing; the two caps are
 * separate, deleting one makes room again, and two requests racing for the last place cannot both get it. Against a
 * temporary PostgreSQL database (skipped unless TEST_DATABASE_URL is set); synthetic users. Tests run in order.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { testServerUrl } from '../helpers/database.js';
import { createWorld, expectProblem, type World } from '../helpers/authz.js';

const CRITERIA = [{ title: 'Contenido', maxPoints: 4 }];
const STORED = JSON.stringify([{ id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', title: 'Contenido', description: null, maxPoints: 4, levels: [] }]);

describe('rubric template limits (AP-FIX-01, PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let w: World;
  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await w.database.pool.query(text, params)).rows as T[];
  const courseCount = async (key: 'A' | 'B') => (await sql<{ n: number }>('SELECT count(*)::int AS n FROM rubric_templates WHERE course_id = $1', [w.courses[key].id]))[0]!.n;
  const sharedCount = async () => (await sql<{ n: number }>("SELECT count(*)::int AS n FROM rubric_templates WHERE scope = 'shared'"))[0]!.n;
  /** Stores `n` templates directly (the API is checked on the last places only). */
  const plant = (n: number, courseId: string | null) =>
    sql(
      `INSERT INTO rubric_templates (scope, course_id, title, criteria, created_by_user_id)
       SELECT $1::rubric_template_scope, $2::uuid, 'Plantilla ' || g, $3::jsonb, $4 FROM generate_series(1, $5::int) g`,
      [courseId ? 'course' : 'shared', courseId, STORED, w.userId('admin'), n],
    );
  const createCourse = (key: 'A' | 'B', title: string, who: 'instructor' | 'designer' | 'admin' | 'instructorB' = key === 'A' ? 'instructor' : 'instructorB') =>
    w.call(who, 'POST', `/courses/${w.courses[key].id}/rubric-templates`, { payload: { title, criteria: CRITERIA } });
  const createShared = (title: string) => w.call('admin', 'POST', '/rubric-templates', { payload: { title, criteria: CRITERIA } });

  before(async () => {
    w = await createWorld();
  });

  after(async () => {
    await w?.close();
  });

  it('a course holds at most 200 templates: the 201st is 409 RUBRIC_TEMPLATE_LIMIT and nothing is stored', async () => {
    await plant(199, w.courses.A.id);
    assert.equal((await createCourse('A', 'La número 200')).statusCode, 201);
    assert.equal(await courseCount('A'), 200);
    for (const who of ['instructor', 'designer', 'admin'] as const) {
      const refused = expectProblem(await createCourse('A', `Una más (${who})`, who), 409, 'RUBRIC_TEMPLATE_LIMIT');
      assert.match(refused.detail, /200/);
    }
    assert.equal(await courseCount('A'), 200);
    assert.equal((await sql("SELECT 1 FROM audit_log WHERE action = 'rubric_template.created' AND metadata::text LIKE '%Una más%'")).length, 0, 'nothing audited');
  });

  it('the caps are separate: another course and shared templates are not affected by a full course', async () => {
    assert.equal((await createCourse('B', 'Plantilla del curso B')).statusCode, 201);
    assert.equal((await createShared('Compartida 1')).statusCode, 201);
  });

  it('at most 200 shared templates: the 201st is 409 RUBRIC_TEMPLATE_LIMIT; course templates still work', async () => {
    await plant(199 - (await sharedCount()) + 1, null);
    assert.equal(await sharedCount(), 200);
    expectProblem(await createShared('Compartida de más'), 409, 'RUBRIC_TEMPLATE_LIMIT');
    assert.equal(await sharedCount(), 200);
    assert.equal((await createCourse('B', 'Otra del curso B')).statusCode, 201, 'course templates do not count toward the shared cap');
  });

  it('deleting a template makes room again', async () => {
    const [{ id }] = (await sql<{ id: string }>('SELECT id FROM rubric_templates WHERE course_id = $1 LIMIT 1', [w.courses.A.id])) as [{ id: string }];
    assert.equal((await w.call('instructor', 'DELETE', `/courses/${w.courses.A.id}/rubric-templates/${id}`)).statusCode, 204);
    assert.equal((await createCourse('A', 'Vuelve a caber')).statusCode, 201);
    expectProblem(await createCourse('A', 'Ya no cabe'), 409, 'RUBRIC_TEMPLATE_LIMIT');
  });

  it('two requests racing for the last place: exactly one is created', async () => {
    await sql('DELETE FROM rubric_templates WHERE course_id = $1 AND title = $2', [w.courses.A.id, 'Vuelve a caber']);
    assert.equal(await courseCount('A'), 199);
    const results = await Promise.all([createCourse('A', 'Carrera 1'), createCourse('A', 'Carrera 2', 'designer')]);
    assert.deepEqual(results.map((r) => r.statusCode).sort(), [201, 409]);
    assert.equal(await courseCount('A'), 200);
  });
});
