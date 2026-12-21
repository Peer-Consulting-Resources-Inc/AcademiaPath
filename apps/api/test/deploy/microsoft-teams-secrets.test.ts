/**
 * AP-MEET-03 deployment wiring: deploy.yml checks the optional Microsoft Teams secrets before deploying (all three or
 * none, each well formed, MEET_TOKEN_KEY present), never prints a value, and gives them to the API only when all three
 * are set, the same way as the Google ones. The check step's own script is run here with synthetic values.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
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
const script = (text: string) =>
  text
    .slice(text.indexOf('run: |') + 'run: |'.length)
    .split('\n')
    .map((line) => line.replace(/^ {10}/, ''))
    .join('\n');

const VALID = {
  MICROSOFT_OAUTH_CLIENT_ID: randomUUID(),
  MICROSOFT_OAUTH_CLIENT_SECRET: `Q8~${randomBytes(18).toString('hex')}.x_y`,
  MICROSOFT_TENANT_ID: randomUUID(),
  MEET_TOKEN_KEY: randomBytes(32).toString('hex'),
};
const check = script(step('Check the optional Microsoft Teams settings'));
const run = (env: Record<string, string>) => {
  const result = spawnSync('bash', ['-c', check], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env }, encoding: 'utf8' });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

describe('deploy.yml: the optional Microsoft Teams secrets (AP-MEET-03)', () => {
  it('none set: passes and Teams stays off; all well formed: passes; values are never printed', () => {
    const none = run({});
    assert.equal(none.status, 0, none.output);
    assert.match(none.output, /stays off/);
    const all = run(VALID);
    assert.equal(all.status, 0, all.output);
    assert.match(all.output, /configured/);
    for (const value of Object.values(VALID)) assert.ok(!all.output.includes(value), 'no value in the output');
    assert.ok(loadConfig({ NODE_ENV: 'test', ...VALID }).microsoftTeams, 'the API accepts what the step accepts');
  });

  it('refuses some but not all, malformed values and a missing MEET_TOKEN_KEY, before anything is deployed', () => {
    for (const missing of ['MICROSOFT_OAUTH_CLIENT_ID', 'MICROSOFT_OAUTH_CLIENT_SECRET', 'MICROSOFT_TENANT_ID']) {
      const result = run({ ...VALID, [missing]: '' });
      assert.equal(result.status, 1, missing);
      assert.match(result.output, /all three Microsoft Teams secrets/);
    }
    assert.equal(run({ ...VALID, MEET_TOKEN_KEY: '' }).status, 1);
    const bad: Array<[string, string]> = [
      ['MICROSOFT_OAUTH_CLIENT_ID', 'not-a-guid'],
      ['MICROSOFT_TENANT_ID', 'contoso.onmicrosoft.com'],
      ['MICROSOFT_OAUTH_CLIENT_SECRET', 'with@sign-that-would-split-the-list'],
    ];
    for (const [name, value] of bad) {
      const result = run({ ...VALID, [name]: value });
      assert.equal(result.status, 1, name);
      assert.ok(!result.output.includes(value), 'the refused value is not printed');
    }
    assert.ok(workflow.indexOf('- name: Check the optional Microsoft Teams settings') < workflow.indexOf('- name: Deploy API'), 'checked before the API is deployed');
  });

  it('gives the API the settings only when all three are set, inside its @-separated list; the web app never gets them', () => {
    const api = step('Deploy API');
    assert.match(api, /if \[ -n "\$MICROSOFT_OAUTH_CLIENT_ID" \] && \[ -n "\$MICROSOFT_OAUTH_CLIENT_SECRET" \] && \[ -n "\$MICROSOFT_TENANT_ID" \]; then/);
    assert.match(api, /TEAMS_VARS="@MICROSOFT_OAUTH_CLIENT_ID=\$\{MICROSOFT_OAUTH_CLIENT_ID\}@MICROSOFT_OAUTH_CLIENT_SECRET=\$\{MICROSOFT_OAUTH_CLIENT_SECRET\}@MICROSOFT_TENANT_ID=\$\{MICROSOFT_TENANT_ID\}"/);
    assert.match(api, /MEET_VARS="\$\{MEET_VARS\}\$\{TEAMS_VARS\}"/);
    assert.doesNotMatch(api, /echo[^\n]*\$\{?(MICROSOFT_OAUTH_CLIENT_SECRET|MICROSOFT_OAUTH_CLIENT_ID|MICROSOFT_TENANT_ID)/, 'never echoed');
    assert.doesNotMatch(step('Deploy web'), /MICROSOFT_/);
    assert.doesNotMatch(workflow, /MICROSOFT_FAKE_BASE_URL/, 'the test-only fake Microsoft address is never deployed');
  });
});
