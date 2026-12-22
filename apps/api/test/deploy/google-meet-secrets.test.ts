/**
 * AP-MEET-02 deployment wiring: deploy.yml checks the optional Google Meet secrets before deploying (both or none, and
 * MEET_TOKEN_KEY with them; each well formed, the access type valid), never prints a value, and gives them to the API
 * only when all three are set, the same way as API_PROXY_TOKEN. AP-OPS-08: MEET_TOKEN_KEY alone is not a Google setting,
 * because Microsoft Teams uses it too. The steps' own scripts are run here with synthetic values.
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
const TEAMS = {
  MICROSOFT_OAUTH_CLIENT_ID: randomUUID(),
  MICROSOFT_OAUTH_CLIENT_SECRET: `Q8~${randomBytes(18).toString('hex')}.x_y`,
  MICROSOFT_TENANT_ID: randomUUID(),
};
const check = script(step('Check the optional Google Meet settings'));
const teamsCheck = script(step('Check the optional Microsoft Teams settings'));
/** "Deploy API" with a stand-in for gcloud that only prints its arguments. */
const deploy = `gcloud() { printf '%s\\n' "$@"; }\n${script(step('Deploy API'))}`;
const run = (env: Record<string, string>, text = check) => {
  const result = spawnSync('bash', ['-c', text], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env }, encoding: 'utf8' });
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

  it('AP-OPS-08: nothing set, Teams with the key only, Google with the key, and Google without the key', () => {
    const { MEET_TOKEN_KEY, ...google } = VALID;
    const cases: Array<{ name: string; env: Record<string, string>; passes: boolean; says: RegExp; api?: string[] }> = [
      { name: 'nothing set', env: {}, passes: true, says: /Google Meet automation stays off/, api: [] },
      { name: 'Teams and the key, no Google', env: { ...TEAMS, MEET_TOKEN_KEY }, passes: true, says: /Google Meet automation stays off/, api: [...Object.keys(TEAMS), 'MEET_TOKEN_KEY'] },
      { name: 'Google and the key', env: VALID, passes: true, says: /Google Meet automation is configured/, api: [...Object.keys(VALID), 'MEET_ACCESS_TYPE'] },
      { name: 'Google without the key', env: google, passes: false, says: /::error::Google Meet also needs the MEET_TOKEN_KEY secret/ },
    ];
    for (const { name, env, passes, says, api } of cases) {
      const result = run(env);
      assert.equal(result.status, passes ? 0 : 1, `${name}: ${result.output}`);
      assert.match(result.output, says, name);
      for (const value of Object.values(env)) assert.ok(!result.output.includes(value), `${name}: no value in the output`);
      if (!api) continue;
      // The rest of the deployment agrees: the Teams check passes and the API gets exactly these optional settings, once each.
      assert.equal(run(env, teamsCheck).status, 0, `${name}: the Teams check`);
      const list = run({ ...env, APP_ORIGINS: 'https://web.example' }, deploy).output.split('\n').find((line) => line.startsWith('--set-env-vars='));
      const names = (list ?? '').split('@').map((entry) => entry.split('=')[0]!).filter((key) => /^(GOOGLE_OAUTH|MICROSOFT|MEET)_/.test(key));
      assert.deepEqual(names.sort(), [...api].sort(), name);
    }
    const teamsOnly = loadConfig({ NODE_ENV: 'test', ...TEAMS, MEET_TOKEN_KEY });
    assert.equal(teamsOnly.googleMeet, null);
    assert.ok(teamsOnly.microsoftTeams, 'the API runs with Teams and without Google');
  });

  it('refuses only one Google secret, malformed values and an unknown access type, before anything is deployed', () => {
    for (const missing of ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET']) {
      // With or without the key.
      for (const key of [VALID.MEET_TOKEN_KEY, '']) {
        const result = run({ ...VALID, MEET_TOKEN_KEY: key, [missing]: '' });
        assert.equal(result.status, 1, missing);
        assert.match(result.output, /both Google Meet secrets/);
      }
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
