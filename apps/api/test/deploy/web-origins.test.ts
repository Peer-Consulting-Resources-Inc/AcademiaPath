/**
 * Deployment wiring for browser sign-in on Cloud Run: infra/web-origins.sh turns the web service's description into
 * the API's APP_ORIGINS (every URL the service reports, exact https://….run.app origins only), and deploy.yml passes
 * that list to the API intact. AP-OPS-09: the custom domains in PUBLIC_WEB_ORIGINS, checked by deploy.yml itself, come
 * first. Skipped where bash or jq are not installed.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig } from '../../src/config.js';

const ROOT = resolve(import.meta.dirname, '../../../..');
const SCRIPT = resolve(ROOT, 'infra/web-origins.sh');
const DETERMINISTIC = 'https://academiapath-web-871079669510.us-central1.run.app';
const DEFAULT_URL = 'https://academiapath-web-q2w3e4r5ta-uc.a.run.app';

const hasTools = (() => {
  try {
    execFileSync('bash', ['-c', 'command -v jq'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const origins = (input: string, canonical = DETERMINISTIC) => {
  const run = spawnSync('bash', [SCRIPT, canonical], { input, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
};
const service = (status?: string, annotated?: unknown) =>
  JSON.stringify({
    metadata: { annotations: annotated === undefined ? {} : { 'run.googleapis.com/urls': typeof annotated === 'string' ? annotated : JSON.stringify(annotated) } },
    status: status === undefined ? {} : { url: status },
  });

describe('web origins for the API (infra/web-origins.sh)', { skip: hasTools ? false : 'bash or jq not installed' }, () => {
  it('lists both Cloud Run URLs of the web service, the deterministic one first, without duplicates', () => {
    assert.equal(origins(service(DEFAULT_URL, [DETERMINISTIC, DEFAULT_URL])), `${DETERMINISTIC},${DEFAULT_URL}`);
    assert.equal(origins(service(DEFAULT_URL)), `${DETERMINISTIC},${DEFAULT_URL}`);
    assert.equal(origins(service(DETERMINISTIC, [DETERMINISTIC])), DETERMINISTIC);
  });

  it('falls back to the deterministic URL when the service is missing or cannot be described', () => {
    assert.equal(origins(''), DETERMINISTIC);
    assert.equal(origins('{}'), DETERMINISTIC);
    assert.equal(origins(service(undefined, 'not json')), DETERMINISTIC);
  });

  it('keeps only exact https://….run.app origins: no wildcards, other schemes, paths or other domains', () => {
    const hostile = ['*', 'https://*.run.app', 'http://academiapath-web-x-uc.a.run.app', 'https://evil.example', 'https://a.run.app.evil.example', 'https://x.run.app/path', 'https://x.run.app:8443', ' https://x.run.app'];
    assert.equal(origins(service('https://evil.example', hostile)), DETERMINISTIC);
  });

  it('produces a value the API accepts as APP_ORIGINS, unchanged', () => {
    const value = origins(service(DEFAULT_URL, [DETERMINISTIC, DEFAULT_URL]));
    const config = loadConfig({ NODE_ENV: 'production', APP_ORIGINS: value, DOCUMENT_STORAGE_DIR: '/var/lib/academiapath/documents' });
    assert.deepEqual(config.allowedOrigins, [DETERMINISTIC, DEFAULT_URL]);
  });
});

describe('deploy.yml passes every web origin to the API', () => {
  const workflow = readFileSync(resolve(ROOT, '.github/workflows/deploy.yml'), 'utf8');
  const apiDeploy = workflow.slice(workflow.indexOf('- name: Deploy API'), workflow.indexOf('- name: Deploy web'));

  it('derives APP_ORIGINS from the web service before the API is deployed', () => {
    const derive = workflow.indexOf('bash infra/web-origins.sh "$WEB_URL"');
    assert.ok(derive > 0, 'the workflow runs infra/web-origins.sh');
    assert.ok(derive < workflow.indexOf('- name: Deploy API'), 'before the API deploy');
    assert.match(workflow, /echo "APP_ORIGINS=\$\{APP_ORIGINS\}" >> "\$GITHUB_ENV"/);
  });

  it('sets the API variables with an @ delimiter, so the comma-separated origin list stays one value', () => {
    assert.match(apiDeploy, /--set-env-vars="\^@\^NODE_ENV=production@[^"]*@APP_ORIGINS=\$\{APP_ORIGINS\}@/);
    assert.doesNotMatch(apiDeploy, /APP_ORIGINS=\$\{WEB_URL\}/, 'not just the deterministic URL');
  });
});

describe('deploy.yml: custom web domains (AP-OPS-09)', { skip: hasTools ? false : 'bash or jq not installed' }, () => {
  const lines = readFileSync(resolve(ROOT, '.github/workflows/deploy.yml'), 'utf8').split('\n');
  /** The shell text of one step, exactly as the runner gets it. */
  const step = (name: string) => {
    const start = lines.indexOf(`      - name: ${name}`);
    assert.ok(start > 0, `the workflow has the step "${name}"`);
    const run = lines.indexOf('        run: |', start);
    const end = lines.findIndex((line, index) => index > run && line !== '' && !line.startsWith('          '));
    return { start, text: lines.slice(run + 1, end < 0 ? undefined : end).map((line) => line.slice(10)).join('\n') };
  };
  const check = step('Check the optional custom web domains');
  const allowed = step('Allowed browser origins (custom domains and every URL of the web service)');
  const LMS = 'https://lms.example.edu';
  const CAMPUS = 'https://campus.academiapath.example';

  /** Runs both steps like the runner does, with a stand-in for gcloud: the result and the APP_ORIGINS they leave. */
  const deploy = (value: string | undefined) => {
    const dir = mkdtempSync(join(tmpdir(), 'ap-origins-'));
    try {
      const file = join(dir, 'env');
      writeFileSync(file, '');
      const base = { PATH: process.env.PATH ?? '/usr/bin:/bin', GITHUB_ENV: file, WEB_SERVICE: 'academiapath-web', REGION: 'us-central1', WEB_URL: DETERMINISTIC, SERVICE: service(DEFAULT_URL, [DETERMINISTIC, DEFAULT_URL]) };
      const run = (text: string, env: Record<string, string>) => spawnSync('bash', ['-e', '-c', text], { cwd: ROOT, env: { ...base, ...env }, encoding: 'utf8' });
      const kept = (name: string) => readFileSync(file, 'utf8').split('\n').flatMap((line) => (line.startsWith(`${name}=`) ? [line.slice(name.length + 1)] : [])).at(-1);
      // GitHub passes an unset variable as an empty string.
      const checked = run(check.text, { PUBLIC_WEB_ORIGINS: value ?? '' });
      if (checked.status !== 0) return { status: checked.status, output: checked.stdout + checked.stderr, origins: undefined };
      const listed = run(`gcloud() { printf '%s' "$SERVICE"; }\n${allowed.text}`, { CUSTOM_ORIGINS: kept('CUSTOM_ORIGINS')! });
      assert.equal(readFileSync(file, 'utf8').trimEnd().split('\n').length, 2, 'each step leaves one line');
      return { status: listed.status, output: checked.stdout + listed.stdout + listed.stderr, origins: kept('APP_ORIGINS') };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('unset: exactly the URLs of the web service, as before', () => {
    const result = deploy(undefined);
    assert.equal(result.status, 0, result.output);
    assert.equal(result.origins, `${DETERMINISTIC},${DEFAULT_URL}`);
    assert.match(result.output, /PUBLIC_WEB_ORIGINS is not set/);
  });

  it('one origin, two origins (spaces allowed) and five: first in the list, before the web service\'s URLs', () => {
    const five = [1, 2, 3, 4, 5].map((n) => `https://lms${n}.example.edu`);
    const cases: Array<[string, string[]]> = [
      [LMS, [LMS]],
      [`${LMS},${CAMPUS}`, [LMS, CAMPUS]],
      [` ${CAMPUS} , ${LMS}\n`, [CAMPUS, LMS]],
      [five.join(','), five],
      // Listing one of the service's own URLs only changes the order.
      [`${LMS},${DEFAULT_URL}`, [LMS, DEFAULT_URL]],
    ];
    for (const [value, custom] of cases) {
      const result = deploy(value);
      assert.equal(result.status, 0, `${value}: ${result.output}`);
      const expected = [...new Set([...custom, DETERMINISTIC, DEFAULT_URL])];
      assert.equal(result.origins, expected.join(','), value);
      // The API takes the list as it is; its first origin is the public address.
      const config = loadConfig({ NODE_ENV: 'production', APP_ORIGINS: result.origins, DOCUMENT_STORAGE_DIR: '/var/lib/academiapath/documents' });
      assert.deepEqual(config.allowedOrigins, expected);
    }
  });

  it('refuses anything but https:// and a domain name, and more than five, with a clear message', () => {
    const invalid = [
      `${LMS}/`,
      `${LMS}/login`,
      `${LMS}?x=1`,
      `${LMS}#x`,
      `${LMS}:8443`,
      'http://lms.example.edu',
      'https://*.example.edu',
      '*',
      'lms.example.edu',
      'https://user@lms.example.edu',
      'https://LMS.example.edu',
      'https://localhost',
      'https://192.0.2.10',
      'https://-lms.example.edu',
      'https://lms..example.edu',
      'https://lms.example.edu@NODE_ENV=development',
      `${LMS};${CAMPUS}`,
      `${LMS} ${CAMPUS}`,
      `${LMS}\nAPP_ORIGINS=https://evil.example`,
      ' ',
    ];
    for (const value of invalid) {
      const result = deploy(value);
      assert.equal(result.status, 1, `${JSON.stringify(value)} is refused`);
      assert.match(result.output, /^::error::Origin 1 in the PUBLIC_WEB_ORIGINS variable is not valid\. Write each one as https:\/\/ and the lowercase domain name only/, value);
    }
    for (const value of [`${LMS},${CAMPUS}/x`, `${LMS},`, `${LMS},,${CAMPUS}`]) assert.match(deploy(value).output, /^::error::Origin 2 in/, value);
    const six = [1, 2, 3, 4, 5, 6].map((n) => `https://lms${n}.example.edu`).join(',');
    assert.match(deploy(six).output, /^::error::The PUBLIC_WEB_ORIGINS variable must list at most 5 origins; it lists 6\./);
  });

  it('reads a repository variable, and checks it before anything is built, migrated or deployed', () => {
    assert.ok(lines.includes('          PUBLIC_WEB_ORIGINS: ${{ vars.PUBLIC_WEB_ORIGINS }}'));
    for (const later of ['Build and push images', 'Run database migrations', 'Deploy API']) assert.ok(check.start < step(later).start, later);
  });
});
