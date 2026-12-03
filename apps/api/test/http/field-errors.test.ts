/**
 * AP-P1-CLOSE: request validation failures (400 VALIDATION_ERROR) list which fields failed and which schema rule
 * (`errors`: `{ field, code }`, `field` a JSON Pointer into the request part), at most 20 entries. They never contain
 * the validator's messages or anything the client sent: no values, and no unknown property names (those are reported
 * on the object that holds them). The formatter is checked directly (the cap, pointers, redaction), and three
 * representative routes are checked end to end with password-like values. Route checks need TEST_DATABASE_URL.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { fieldErrorsOf, MAX_FIELD_ERRORS } from '../../src/http/errors.js';
import { createWorld, PEOPLE, WEB_ORIGIN, type World } from '../helpers/authz.js';
import { testServerUrl } from '../helpers/database.js';

// Password-like values a client might send; none may ever come back in a response.
const SECRET = 'Tr0ub4dor&3-p1close-SECRET';
const SECRET_KEY = 'otp-p1close-KEY-9137';

describe('field-level validation errors: the formatter', () => {
  it('maps each schema failure to a JSON Pointer and the failed rule, and nothing else', () => {
    // Ajv's errors carry more than is read (schemaPath, message, and data in verbose mode); none of it is passed on.
    const ajvErrors = [
        { keyword: 'maxLength', instancePath: '/password', schemaPath: '#/properties/password/maxLength', params: { limit: 1024 }, message: `must NOT have more than 1024 characters: ${SECRET}`, data: SECRET },
        { keyword: 'required', instancePath: '/preferences/0', schemaPath: '#/required', params: { missingProperty: 'enabled' }, message: "must have required property 'enabled'" },
        { keyword: 'required', instancePath: '', schemaPath: '#/required', params: { missingProperty: 'a/b~c' }, message: 'x' },
        { keyword: 'additionalProperties', instancePath: '/preferences/0', schemaPath: '#/additionalProperties', params: { additionalProperty: SECRET_KEY }, message: 'must NOT have additional properties' },
    ];
    const errors = fieldErrorsOf(ajvErrors, 'body');
    assert.deepEqual(errors, [
      { field: '/body/password', code: 'maxLength' },
      { field: '/body/preferences/0/enabled', code: 'required' },
      { field: '/body/a~1b~0c', code: 'required' },
      { field: '/body/preferences/0', code: 'additionalProperties' },
    ]);
    const text = JSON.stringify(errors);
    assert.ok(!text.includes(SECRET) && !text.includes(SECRET_KEY), text);
    for (const entry of errors) assert.deepEqual(Object.keys(entry).sort(), ['code', 'field']);
  });

  it(`never lists more than ${MAX_FIELD_ERRORS} entries`, () => {
    assert.equal(MAX_FIELD_ERRORS, 20);
    const many = Array.from({ length: 45 }, (_, n) => ({ keyword: 'type', instancePath: `/items/${n}`, params: { type: 'string' } }));
    const errors = fieldErrorsOf(many, 'body');
    assert.equal(errors.length, 20);
    assert.deepEqual(errors.at(-1), { field: '/body/items/19', code: 'type' });
    assert.equal(fieldErrorsOf(many.slice(0, 3), 'querystring').length, 3);
  });

  it('names the request part, and the whole part when the failure is at its root', () => {
    assert.deepEqual(fieldErrorsOf([{ keyword: 'type', instancePath: '', params: { type: 'object' } }], 'body'), [{ field: '/body', code: 'type' }]);
    assert.deepEqual(fieldErrorsOf([{ keyword: 'format', instancePath: '/id', params: { format: 'uuid' } }], 'params'), [{ field: '/params/id', code: 'format' }]);
    assert.deepEqual(fieldErrorsOf([{ keyword: 'type', instancePath: '/x' }], undefined), [{ field: '/x', code: 'type' }]);
  });
});

describe('field-level validation errors on representative routes (PostgreSQL)', { skip: testServerUrl ? false : 'TEST_DATABASE_URL not set' }, () => {
  let world: World;

  before(async () => {
    world = await createWorld();
  });

  after(async () => {
    await world?.close();
  });

  const post = (url: string, payload: unknown) =>
    world.app.inject({ method: 'POST', url: `/api/v1${url}`, payload: payload as object, headers: { origin: WEB_ORIGIN } });

  /** A 400 VALIDATION_ERROR problem with exactly `expected` field errors, and none of `secrets` anywhere in it. */
  function expectFieldErrors(res: LightMyRequestResponse, expected: Array<{ field: string; code: string }>, secrets: string[] = [SECRET, SECRET_KEY]) {
    assert.equal(res.statusCode, 400, res.body);
    assert.match(String(res.headers['content-type']), /^application\/problem\+json/);
    const problem = res.json();
    assert.deepEqual(Object.keys(problem).sort(), ['code', 'detail', 'errors', 'status', 'title', 'type']);
    assert.equal(problem.code, 'VALIDATION_ERROR');
    assert.equal(problem.detail, 'Request validation failed.');
    assert.deepEqual(problem.errors, expected);
    for (const entry of problem.errors) assert.deepEqual(Object.keys(entry).sort(), ['code', 'field']);
    for (const secret of secrets) assert.ok(!res.body.includes(secret), `the response repeats a submitted value: ${res.body}`);
  }

  it('POST /auth/login: an over-long password and an unknown property are named, never repeated', async () => {
    expectFieldErrors(await post('/auth/login', { email: PEOPLE.student, password: `${SECRET}${'x'.repeat(1024)}` }), [{ field: '/body/password', code: 'maxLength' }]);
    expectFieldErrors(await post('/auth/login', { email: PEOPLE.student, password: SECRET, [SECRET_KEY]: SECRET }), [{ field: '/body', code: 'additionalProperties' }]);
    expectFieldErrors(await post('/auth/login', { email: PEOPLE.student }), [{ field: '/body/password', code: 'required' }]);
    // Other failures keep their shape: no `errors` member.
    const wrong = await post('/auth/login', { email: PEOPLE.student, password: SECRET });
    assert.equal(wrong.statusCode, 401);
    assert.equal('errors' in wrong.json(), false);
    assert.ok(!wrong.body.includes(SECRET));
  });

  it('POST /auth/activate: a short new password and a missing token are named, never repeated', async () => {
    const short = 'Pw-9!x';
    expectFieldErrors(await post('/auth/activate', { token: 't'.repeat(43), password: short }), [{ field: '/body/password', code: 'minLength' }], [short]);
    expectFieldErrors(await post('/auth/activate', { password: SECRET }), [{ field: '/body/token', code: 'required' }]);
  });

  it('PUT /me/notification-preferences: a wrong value deep in the body, and an unknown query parameter', async () => {
    expectFieldErrors(
      await world.call('student', 'PUT', '/me/notification-preferences', { payload: { preferences: [{ type: 'announcement', channel: 'in_app', enabled: SECRET }] } }),
      [{ field: '/body/preferences/0/enabled', code: 'type' }],
    );
    expectFieldErrors(
      await world.call('student', 'PUT', '/me/notification-preferences', { payload: { preferences: [{ type: 'announcement', channel: 'in_app', enabled: true, [SECRET_KEY]: 1 }] } }),
      [{ field: '/body/preferences/0', code: 'additionalProperties' }],
    );
    expectFieldErrors(await world.call('student', 'GET', `/me/notification-preferences?${SECRET_KEY}=${SECRET}`), [{ field: '/querystring', code: 'additionalProperties' }]);
  });
});
