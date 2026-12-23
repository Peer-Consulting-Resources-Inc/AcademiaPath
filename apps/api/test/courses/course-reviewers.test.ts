/**
 * AP-UX-01: who else can approve a course's content (`GET /courses/:id/reviewers`), against a temporary PostgreSQL
 * database. Skipped unless TEST_DATABASE_URL is set. All users are synthetic.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { userCredentials, users } from '../../src/db/schema/index.js';
import { createWorld, expectProblem, expectUnauthenticated, PEOPLE, type Person } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';

type Reviewers = { reviewers: Array<{ givenName: string; familyName: string; as: 'course_reviewer' | 'administrator' }>; hasMore: boolean };

describe('people who can approve content (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let world: Awaited<ReturnType<typeof createWorld>>;
  let url: string;
  const name = async (person: Person) => {
    const [user] = await world.database.db.select().from(users).where(eq(users.email, PEOPLE[person]));
    return `${user!.givenName} ${user!.familyName}`;
  };
  const list = async (who: Person) => {
    const body = await world.ok<Reviewers>(who, 'GET', url, 200);
    return body.reviewers.map((person) => [`${person.givenName} ${person.familyName}`, person.as]);
  };

  before(async () => {
    world = await createWorld();
    url = `/courses/${world.courses.A.id}/reviewers`;
  });
  after(async () => {
    await world?.close();
  });

  it('names the course reviewers first, then administrators, never the caller', async () => {
    const [designer, admin] = [await name('designer'), await name('admin')];
    assert.deepEqual(await list('instructor'), [[designer, 'course_reviewer'], [admin, 'administrator']]);
    assert.deepEqual(await list('designer'), [[admin, 'administrator']]);
    assert.deepEqual(await list('admin'), [[designer, 'course_reviewer']]);
  });

  it('is for people who submit or review content in this course, and shows names only', async () => {
    expectUnauthenticated(await world.call(null, 'GET', url));
    for (const person of ['assistant', 'student'] as const) expectProblem(await world.call(person, 'GET', url), 403, 'FORBIDDEN');
    for (const person of ['outsider', 'instructorB', 'designerB'] as const) expectProblem(await world.call(person, 'GET', url), 404, 'NOT_FOUND');
    expectProblem(await world.call('instructor', 'GET', '/courses/not-an-id/reviewers'), 400, 'VALIDATION_ERROR');
    const { reviewers } = await world.ok<Reviewers>('instructor', 'GET', url, 200);
    for (const person of reviewers) assert.deepEqual(Object.keys(person).sort(), ['as', 'familyName', 'givenName']);
  });

  it('leaves out people who cannot approve: removed from the course, deactivated or never activated', async () => {
    const { db } = world.database;
    const [invited] = await db.insert(users).values({ email: 'invited@academiapath.example', givenName: 'Invited', familyName: 'Person' }).returning();
    await world.ok('admin', 'POST', `/courses/${world.courses.A.id}/enrollments`, 201, { payload: { userId: invited!.id, role: 'design_team' } });
    const second = await name('outsider');
    const enrolled = await world.ok<{ id: string }>('admin', 'POST', `/courses/${world.courses.A.id}/enrollments`, 201, { payload: { email: PEOPLE.outsider, role: 'design_team' } });
    const names = async () => (await list('instructor')).map(([person]) => person);
    assert.ok((await names()).includes(second));
    assert.ok(!(await names()).includes('Invited Person'), 'an account without a password yet cannot approve');
    await world.ok('admin', 'PUT', `/courses/${world.courses.A.id}/enrollments/${enrolled.id}`, 200, { payload: { status: 'inactive' } });
    assert.ok(!(await names()).includes(second));
    const designer = await name('designer');
    await db.update(users).set({ isActive: false }).where(eq(users.email, PEOPLE.designer));
    assert.ok(!(await names()).includes(designer));
    await db.update(users).set({ isActive: true }).where(eq(users.email, PEOPLE.designer));
  });

  it('an administrator in the design team is listed once, and a long list says there are more', async () => {
    const { db } = world.database;
    const enrolled = await world.ok<{ id: string }>('admin', 'POST', `/courses/${world.courses.A.id}/enrollments`, 201, { payload: { email: PEOPLE.admin, role: 'design_team' } });
    const admin = await name('admin');
    assert.deepEqual((await list('instructor')).filter(([person]) => person === admin), [[admin, 'course_reviewer']]);
    await world.ok('admin', 'PUT', `/courses/${world.courses.A.id}/enrollments/${enrolled.id}`, 200, { payload: { status: 'inactive' } });
    const [credential] = await db.select().from(userCredentials).limit(1);
    const more = await db
      .insert(users)
      .values(Array.from({ length: 20 }, (_, index) => ({ email: `extra-admin-${index}@academiapath.example`, givenName: 'Extra', familyName: `Admin ${String(index).padStart(2, '0')}`, systemRole: 'administrator' as const })))
      .returning();
    await db.insert(userCredentials).values(more.map((user) => ({ userId: user.id, passwordHash: credential!.passwordHash })));
    const body = await world.ok<Reviewers>('instructor', 'GET', url, 200);
    assert.deepEqual([body.reviewers.length, body.hasMore, body.reviewers[0]!.as], [20, true, 'course_reviewer']);
  });
});
