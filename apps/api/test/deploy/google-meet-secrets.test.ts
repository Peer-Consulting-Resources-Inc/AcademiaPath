/**
 * AP-MEET-02 deployment wiring: deploy.yml checks the optional Google Meet secrets before deploying (all three or
 * none, each well formed, the access type valid), never prints a value, and gives them to the API only when all three
 * are set, the same way as API_PROXY_TOKEN. The check step's own script is run here with synthetic values.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig } from '../../src/config.js';

const ROOT = resolve(import.meta.dirname, '../../../..');
const workflow = readFileSync(resolve(ROOT, '.github/workflows/deploy.yml'), 'utf8');
const step = (name: string) => {
  const start = workflow.indexOf(`- name: ${name}`);
  assert.ok(start > 0, `step "${name}"`);
  const end = workflow.indexOf('\n      - name:', start + 1);
  return workflow.slice(start, end);
};
/** The `run: |` block of a step, as bash text. */
const script = (text: string) =>
  text
    .slice(text.indexOf('run: |') + 'run: |'.length)
    .split('\n')
    .map((line) => line.replace(/^ {10}/, ''))
    .join('\n');

const VALID = {
  GOOGLE_OAUTH_CLIENT_ID: '123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com',
  GOOGLE_OAUTH_CLIENT_SECRET: `GOCSPX-${randomBytes(21).toString('base64url')}`,
  MEET_TOKEN_KEY: randomBytes(32).toString('hex'),
};
const check = script(step('Check the optional Google Meet settings'));
const run = (env: Record<string, string>) => {
  const result = spawnSync('bash', ['-c', check], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env }, encoding: 'utf8' });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

describe('deploy.yml: the optional Google Meet secrets (AP-MEET-02)', () => {
  it('none set: passes and Meet stays off; all three well formed: passes; values are never printed', () => {
    const none = run({});
    assert.equal(none.status, 0, none.output);
    assert.match(none.output, /stays off/);
    const all = run(VALID);
    assert.equal(all.status, 0, all.output);
    assert.match(all.output, /configured/);
    for (const value of Object.values(VALID)) assert.ok(!all.output.includes(value), 'no value in the output');
    assert.equal(run({ ...VALID, MEET_ACCESS_TYPE: 'RESTRICTED' }).status, 0);
    // The API accepts exactly what the step accepts.
    assert.ok(loadConfig({ NODE_ENV: 'test', ...VALID }).googleMeet);
  });

  it('refuses some but not all, malformed values and an unknown access type, before anything is deployed', () => {
    for (const missing of Object.keys(VALID)) {
      const result = run({ ...VALID, [missing]: '' });
      assert.equal(result.status, 1, missing);
      assert.match(result.output, /all three Google Meet secrets/);
    }
    const bad: Array<[string, string]> = [
      ['GOOGLE_OAUTH_CLIENT_ID', 'not-a-client@example.com'],
      ['GOOGLE_OAUTH_CLIENT_SECRET', 'with@sign-that-would-split-the-list'],
      ['MEET_TOKEN_KEY', VALID.MEET_TOKEN_KEY.slice(0, 62)],
      ['MEET_TOKEN_KEY', `${VALID.MEET_TOKEN_KEY}z`],
    ];
    for (const [name, value] of bad) {
      const result = run({ ...VALID, [name]: value });
      assert.equal(result.status, 1, name);
      assert.ok(!result.output.includes(value), 'the refused value is not printed');
    }
    assert.equal(run({ ...VALID, MEET_ACCESS_TYPE: 'PUBLIC' }).status, 1);
    assert.ok(workflow.indexOf('- name: Check the optional Google Meet settings') < workflow.indexOf('- name: Deploy API'), 'checked before the API is deployed');
  });

  it('gives the API the settings only when all three are set, inside its @-separated list; the web app never gets them', () => {
    const api = step('Deploy API');
    assert.match(api, /if \[ -n "\$GOOGLE_OAUTH_CLIENT_ID" \] && \[ -n "\$GOOGLE_OAUTH_CLIENT_SECRET" \] && \[ -n "\$MEET_TOKEN_KEY" \]; then/);
    assert.match(api, /MEET_VARS="@GOOGLE_OAUTH_CLIENT_ID=\$\{GOOGLE_OAUTH_CLIENT_ID\}@GOOGLE_OAUTH_CLIENT_SECRET=\$\{GOOGLE_OAUTH_CLIENT_SECRET\}@MEET_TOKEN_KEY=\$\{MEET_TOKEN_KEY\}@MEET_ACCESS_TYPE=/);
    assert.match(api, /--set-env-vars="\^@\^[^"]*\$\{PROXY_TOKEN_VAR\}\$\{MEET_VARS\}"/);
    assert.doesNotMatch(api, /echo[^\n]*\$\{?(GOOGLE_OAUTH_CLIENT_SECRET|MEET_TOKEN_KEY|GOOGLE_OAUTH_CLIENT_ID)/, 'never echoed');
    assert.doesNotMatch(step('Deploy web'), /GOOGLE_OAUTH|MEET_TOKEN_KEY/);
    assert.doesNotMatch(workflow, /GOOGLE_FAKE_BASE_URL/, 'the test-only fake Google address is never deployed');
  });
});
