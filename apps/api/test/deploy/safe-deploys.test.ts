/**
 * AP-OPS-10: a bad deployment never takes the site down. Every script of deploy.yml runs here in order, like on GitHub's
 * runner, against an imaginary Cloud Run (test/helpers/fake-cloud-run.mjs stands in for gcloud and curl): a new revision
 * gets traffic only after its tests, a failure leaves or puts back the previous revisions, and rollback.yml goes back by
 * hand. Skipped where bash or jq are not installed.
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';

const ROOT = resolve(import.meta.dirname, '../../../..');
const FAKE = resolve(import.meta.dirname, '../helpers/fake-cloud-run.mjs');
const API = 'academiapath-api';
const WEB = 'academiapath-web';

const hasTools = (() => {
  try {
    execFileSync('bash', ['-c', 'command -v jq'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

interface Step {
  name: string;
  condition: string | undefined;
  env: Record<string, string>;
  script: string;
}
/** The steps of a workflow that run a script, and the workflow's own variables. */
const load = (file: string) => {
  const text = readFileSync(resolve(ROOT, '.github/workflows', file), 'utf8');
  const variables = (block: string, indent: number) =>
    Object.fromEntries([...block.matchAll(new RegExp(`^ {${indent}}([A-Z_]+): "?(.*?)"?$`, 'gm'))].map((match) => [match[1]!, match[2]!]));
  const steps = text
    .slice(text.indexOf('    steps:\n'))
    .split(/\n(?= {6}- )/)
    .slice(1)
    .flatMap((block): Step[] => {
      const name = /^ {6}- name: (.*)$/m.exec(block)?.[1];
      const run = /^ {8}run: (.*)$/m.exec(block);
      if (!name || !run) return [];
      const script = run[1] === '|' ? block.slice(run.index + run[0].length + 1).replace(/^ {10}/gm, '') : run[1]!;
      return [{ name, condition: /^ {8}if: (.*)$/m.exec(block)?.[1], env: variables(block.slice(0, run.index), 10), script }];
    });
  return { text, env: variables(text.slice(text.indexOf('\nenv:\n'), text.indexOf('\njobs:\n')), 2), steps };
};
const deployment = load('deploy.yml');
const rollback = load('rollback.yml');

type Target = { revisionName: string; percent?: number; tag?: string };
interface State {
  services: Record<string, { status: { traffic: Target[] }; spec: { traffic: Target[] } }>;
  revisions: Record<string, { service: string; build: string; ready: boolean }>;
  broken?: Array<{ service: string; build: string; path: string; tagged?: boolean; apiBuild?: string }>;
  fail?: { start?: string; unanswered?: string; gcloud?: Record<string, number> };
  calls: string[];
  requests: string[];
  deploys: Array<{ service: string; flags: Record<string, string | true> }>;
}

const folders: string[] = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

const commit = (letter: string) => letter.repeat(40);

/** An imaginary Cloud Run where build "a" of both services serves, as deployed before AP-OPS-10 (traffic on LATEST). */
const cloud = (empty = false) => {
  const folder = mkdtempSync(join(tmpdir(), 'ap-deploy-'));
  folders.push(folder);
  const file = join(folder, 'cloud.json');
  for (const tool of ['gcloud', 'curl', 'docker', 'sleep']) {
    writeFileSync(join(folder, tool), tool === 'gcloud' || tool === 'curl' ? `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" ${tool} "$@"\n` : '#!/bin/sh\nexit 0\n');
    chmodSync(join(folder, tool), 0o755);
  }
  const first = (service: string) => {
    const revisionName = `${service}-00001-old`;
    const url = `https://${service}-q2w3e4r5ta-uc.a.run.app`;
    return { metadata: { name: service, annotations: {} }, spec: { traffic: [{ latestRevision: true, percent: 100 }] }, status: { url, latestReadyRevisionName: revisionName, traffic: [{ latestRevision: true, revisionName, percent: 100 }] } };
  };
  const revision = (service: string) => ({ service, build: commit('a'), ready: true });
  const write = (state: object) => writeFileSync(file, JSON.stringify(state));
  const read = () => JSON.parse(readFileSync(file, 'utf8')) as State;
  write({
    services: empty ? {} : { [API]: first(API), [WEB]: first(WEB) },
    revisions: empty ? {} : { [`${API}-00001-old`]: revision(API), [`${WEB}-00001-old`]: revision(WEB) },
    calls: [],
    requests: [],
    deploys: [],
  });
  const revisionOf = (service: string, find: (target: Target) => boolean) => read().services[service]?.status.traffic.find(find)?.revisionName;
  const build = (name: string | undefined) => (name ? (read().revisions[name]?.build[0] ?? '?') : '-');

  /** Runs a workflow's scripts like the runner: stops at the first failure, then only the steps that ask for failures. */
  const run = async (workflow: typeof deployment, letter: string, options: { cancelAfter?: string } = {}) => {
    const kept = join(folder, 'github-env');
    writeFileSync(kept, '');
    const before = read();
    write({ ...before, calls: [], requests: [], deploys: [] });
    let status: 'success' | 'failure' | 'cancelled' = 'success';
    let output = '';
    const ran: string[] = [];
    const serving: string[] = [];
    for (const step of workflow.steps) {
      const always = step.condition === 'failure() || cancelled()';
      assert.ok(always || step.condition === undefined, `${step.name}: a condition this test does not know`);
      if (always === (status === 'success')) continue;
      const passedOn = Object.fromEntries(readFileSync(kept, 'utf8').split('\n').filter(Boolean).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
      // Optional secrets and variables are not set: GitHub passes them as empty strings.
      const own = Object.fromEntries(Object.entries(step.env).map(([name, value]) => [name, value.startsWith('${{') ? '' : value]));
      const env = { PATH: `${folder}:${process.env.PATH ?? '/usr/bin:/bin'}`, FAKE_CLOUD: file, GITHUB_ENV: kept, GITHUB_SHA: commit(letter), ...workflow.env, ...passedOn, ...own };
      const result = await new Promise<{ ok: boolean; text: string }>((done) => execFile('bash', ['-e', '-c', step.script], { cwd: ROOT, env }, (error, stdout, stderr) => done({ ok: !error, text: stdout + stderr })));
      ran.push(step.name);
      serving.push(`${build(live(API))}${build(live(WEB))}`);
      output += `\n# ${step.name}\n${result.text}`;
      if (!result.ok && status === 'success') status = 'failure';
      if (status === 'success' && options.cancelAfter === step.name) status = 'cancelled';
    }
    const state = read();
    return { status, output, ran, serving, state, moves: state.calls.filter((call) => call.includes('update-traffic')) };
  };
  const live = (service: string) => revisionOf(service, (target) => target.percent === 100);
  const tagged = (service: string, tag: string) => revisionOf(service, (target) => target.tag === tag);
  return {
    run,
    deploy: (letter: string, options?: { cancelAfter?: string }) => run(deployment, letter, options),
    rollBack: () => run(rollback, 'f'),
    /** The builds that serve people: API, then web. */
    serving: () => `${build(live(API))}${build(live(WEB))}`,
    /** The builds a manual rollback would go to. */
    previous: () => `${build(tagged(API, 'previous'))}${build(tagged(WEB, 'previous'))}`,
    change: (values: Partial<State>) => write({ ...read(), broken: undefined, fail: undefined, ...values }),
    edit: (change: (state: State) => void) => {
      const state = read();
      change(state);
      write(state);
    },
  };
};

const options = { skip: hasTools ? false : 'bash or jq not installed', concurrency: 4 };

describe('deploy.yml: a new revision is tested before it gets traffic (AP-OPS-10)', options, () => {
  it('passes: API first, then web, then traffic API → web; the revisions they replace are kept as "previous"', async () => {
    const site = cloud();
    const result = await site.deploy('b');
    assert.equal(result.status, 'success', result.output);
    assert.equal(site.serving(), 'bb');
    assert.equal(site.previous(), 'aa');

    // Both revisions are created without traffic, and each test comes before the traffic it protects.
    assert.deepEqual(result.state.deploys.map(({ service, flags }) => [service, flags['no-traffic'], flags.tag]), [[API, true, 'candidate'], [WEB, true, 'candidate']]);
    const at = (step: string) => result.serving[result.ran.indexOf(step)];
    assert.equal(at('Deploy API'), 'aa');
    assert.equal(at('Test the new API revision (no traffic yet)'), 'aa');
    assert.equal(at('Deploy web'), 'aa');
    assert.equal(at('Test the new web revision (no traffic yet)'), 'aa');
    assert.equal(at('Send traffic to the new API revision'), 'ba');
    assert.equal(at('Test the new web revision with the new API'), 'ba');
    assert.equal(at('Send traffic to the new web revision'), 'bb');
    assert.equal(result.ran.at(-1), 'Smoke test', 'the smoke test of the public addresses stays');
    assert.deepEqual(result.moves, [`run services update-traffic ${API}`, `run services update-traffic ${WEB}`], 'one traffic change each');

    // Migrations run before any new revision exists.
    const calls = result.state.calls;
    assert.ok(calls.indexOf('run jobs deploy academiapath-migrate') < calls.indexOf(`run deploy ${API}`));

    // The next deployment finds the traffic on a named revision (no longer on LATEST) and works the same way.
    const next = await site.deploy('c');
    assert.equal(next.status, 'success', next.output);
    assert.equal(site.serving(), 'cc');
    assert.equal(site.previous(), 'bb');
  });

  it('the new API fails its smoke test: no traffic moves, the web app is not deployed, and the run fails clearly', async () => {
    for (const path of ['/api/v1/health', '/api/v1/ready']) {
      const site = cloud();
      site.change({ broken: [{ service: API, build: commit('b'), path }] });
      const result = await site.deploy('b');
      assert.equal(result.status, 'failure');
      assert.equal(site.serving(), 'aa');
      assert.deepEqual(result.moves, [], 'traffic was never touched');
      assert.deepEqual(result.state.deploys.map(({ service }) => service), [API]);
      assert.match(result.output, /::error::The new API revision academiapath-api-00003-new failed its smoke test, so it gets no traffic\./);
      assert.match(result.output, /::error::academiapath-api did not change: academiapath-api-00001-old keeps serving\./);
      assert.match(result.output, /::error::academiapath-web did not change: academiapath-web-00001-old keeps serving\./);
    }
  });

  it('the new API answers from another build: refused as well', async () => {
    const site = cloud();
    // As if the image had been built from another commit.
    const stale = { ...deployment, steps: deployment.steps.map((step) => (step.name === 'Deploy API' ? { ...step, script: `export GITHUB_SHA=${commit('9')}\n${step.script}` } : step)) };
    const result = await site.run(stale, 'b');
    assert.equal(result.status, 'failure');
    assert.match(result.output, new RegExp(`reports build ${commit('9')}, expected ${commit('b')}`));
    assert.equal(site.serving(), 'aa');
    assert.deepEqual(result.moves, []);
  });

  it('the new web app fails before the switch: no traffic moves at all', async () => {
    const site = cloud();
    site.change({ broken: [{ service: WEB, build: commit('b'), path: '/login' }] });
    const result = await site.deploy('b');
    assert.equal(result.status, 'failure');
    assert.equal(site.serving(), 'aa');
    assert.deepEqual(result.moves, []);
    assert.match(result.output, /::error::The new web revision academiapath-web-00004-new failed its smoke test, so it gets no traffic\./);
  });

  it('the new web app fails with the new API, after the API switched: the API goes back to its previous revision', async () => {
    const site = cloud();
    assert.equal((await site.deploy('b')).status, 'success');
    site.change({ broken: [{ service: WEB, build: commit('c'), path: '/api/v1/ready', apiBuild: commit('c') }] });
    const result = await site.deploy('c');
    assert.equal(result.status, 'failure');
    assert.equal(result.serving[result.ran.indexOf('Send traffic to the new API revision')], 'cb', 'the API had switched');
    assert.ok(!result.ran.includes('Send traffic to the new web revision'), 'the web app never got traffic');
    assert.equal(site.serving(), 'bb');
    assert.equal(site.previous(), 'aa', 'a rollback still goes to the version before the one that serves');
    assert.match(result.output, /::error::The new web revision academiapath-web-00006-new failed its smoke test against the new API, so it gets no traffic\./);
    assert.match(result.output, /::error::academiapath-api was switched back: academiapath-api-00003-new serves again\./);

    // The fixed version deploys normally afterwards.
    site.change({});
    assert.equal((await site.deploy('d')).status, 'success');
    assert.equal(site.serving(), 'dd');
    assert.equal(site.previous(), 'bb');
  });

  it('the public address fails after both switched, or the run is cancelled half-way: both services go back', async () => {
    const site = cloud();
    site.change({ broken: [{ service: WEB, build: commit('b'), path: '/login', tagged: false }] });
    const failed = await site.deploy('b');
    assert.equal(failed.status, 'failure');
    assert.equal(failed.serving[failed.ran.indexOf('Send traffic to the new web revision')], 'bb');
    assert.equal(site.serving(), 'aa');
    assert.equal(site.previous(), '--', 'there is no version before the first one');

    site.change({});
    const cancelled = await site.deploy('c', { cancelAfter: 'Send traffic to the new API revision' });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(site.serving(), 'aa');
  });

  it('a switch whose answer was lost is undone too, although Cloud Run still reports the previous revision', async () => {
    const site = cloud();
    site.change({ fail: { unanswered: API } });
    const result = await site.deploy('b');
    assert.equal(result.status, 'failure');
    assert.deepEqual(result.moves, [`run services update-traffic ${API}`, `run services update-traffic ${API}`]);
    assert.equal(result.state.services[API]!.spec.traffic.find((target) => target.percent === 100)?.revisionName, `${API}-00001-old`);
    assert.equal(site.serving(), 'aa');
  });

  it('switching back is retried, and when it cannot be done the message has the command to run by hand', async () => {
    const broken = [{ service: WEB, build: commit('b'), path: '/api/v1/ready', apiBuild: commit('b') }];
    const update = `run services update-traffic ${API}`;
    // The first change (the switch) must work, so the failures are armed right after it.
    const arm = (times: number) => ({ ...deployment, steps: deployment.steps.map((step) => (step.name === 'Test the new web revision with the new API' ? { ...step, script: `node -e 'const fs = require("fs"); const s = JSON.parse(fs.readFileSync(process.env.FAKE_CLOUD)); s.fail = { gcloud: { "${update}": ${times} } }; fs.writeFileSync(process.env.FAKE_CLOUD, JSON.stringify(s))'\n${step.script}` } : step)) });
    const slow = cloud();
    slow.change({ broken });
    assert.equal((await slow.run(arm(2), 'b')).status, 'failure');
    assert.equal(slow.serving(), 'aa', 'the third try worked');

    const stuck = cloud();
    stuck.change({ broken });
    const result = await stuck.run(arm(3), 'b');
    assert.equal(stuck.serving(), 'ba');
    assert.match(result.output, /::error::academiapath-api could NOT be switched back\. Run now: gcloud run services update-traffic academiapath-api --region=us-central1 --to-revisions=academiapath-api-00001-old=100/);
  });

  it('a new revision that does not start: the previous ones keep serving, and the next deployment and a rollback still work', async () => {
    const site = cloud();
    assert.equal((await site.deploy('b')).status, 'success');
    site.change({ fail: { start: API } });
    const result = await site.deploy('c');
    assert.equal(result.status, 'failure');
    assert.equal(site.serving(), 'bb');
    assert.deepEqual(result.moves, []);

    // The tag "candidate" now sits on a revision that never started, which blocks other traffic changes.
    site.change({});
    const back = await site.rollBack();
    assert.equal(back.status, 'success', back.output);
    assert.equal(site.serving(), 'aa');
    assert.equal((await site.deploy('d')).status, 'success');
    assert.equal(site.serving(), 'dd');
  });

  it('stops before anything is built when Cloud Run cannot be read or traffic is split; a failure before that touches nothing', async () => {
    const unreadable = cloud();
    unreadable.change({ fail: { gcloud: { 'run services list': 1 } } });
    const split = cloud();
    split.edit((state) => {
      const targets = [{ revisionName: `${API}-00001-old`, percent: 50 }, { revisionName: `${API}-00000-older`, percent: 50 }];
      state.services[API]!.spec.traffic = targets;
      state.services[API]!.status.traffic = targets;
    });
    for (const [site, message] of [[unreadable, /the request failed/], [split, /::error::Traffic of academiapath-api is split or still moving/]] as const) {
      const result = await site.deploy('b');
      assert.equal(result.status, 'failure');
      assert.match(result.output, message);
      assert.match(result.output, /The run stopped before it deployed anything: traffic was not touched\./);
      assert.ok(!result.ran.includes('Build and push images'));
      assert.deepEqual(result.moves, []);
      assert.deepEqual(result.state.deploys, []);
    }
  });

  it('the first deployment of a new environment works: gcloud refuses --no-traffic for a service that does not exist', async () => {
    const site = cloud(true);
    const result = await site.deploy('b');
    assert.equal(result.status, 'success', result.output);
    assert.equal(site.serving(), 'bb');
    assert.equal((await site.deploy('c')).status, 'success');
    assert.equal(site.serving(), 'cc');
  });
});

describe('rollback.yml: back to the previous revisions by hand (AP-OPS-10)', options, () => {
  it('moves both services back, web first, with no build, migration or new revision; running it again changes nothing', async () => {
    const site = cloud();
    await site.deploy('b');
    await site.deploy('c');
    const result = await site.rollBack();
    assert.equal(result.status, 'success', result.output);
    assert.equal(site.serving(), 'bb');
    assert.match(result.output, new RegExp(`::notice::Rolled back to build ${commit('b')}`));
    assert.deepEqual(result.moves, [`run services update-traffic ${WEB}`, `run services update-traffic ${API}`]);
    assert.ok(result.state.calls.every((call) => /^run services (describe|update-traffic) /.test(call)), result.state.calls.join('\n'));

    const again = await site.rollBack();
    assert.equal(again.status, 'success');
    assert.match(again.output, /::notice::Both services already serve their previous revision/);
    assert.deepEqual(again.moves, []);
    assert.equal(site.serving(), 'bb', 'it does not return to the version that was rolled back');

    // The next deployment starts from the version that serves now.
    assert.equal((await site.deploy('d')).status, 'success');
    assert.equal(site.serving(), 'dd');
    assert.equal(site.previous(), 'bb');
  });

  it('a second run finishes a rollback that stopped half-way', async () => {
    const site = cloud();
    await site.deploy('b');
    site.change({ fail: { gcloud: { [`run services update-traffic ${API}`]: 1 } } });
    const half = await site.rollBack();
    assert.equal(half.status, 'failure');
    assert.equal(site.serving(), 'ba');
    assert.match(half.output, /::error::The web app is back on academiapath-web-00001-old, but the API still serves academiapath-api-00003-new\. Run this workflow again\./);
    const rest = await site.rollBack();
    assert.equal(rest.status, 'success', rest.output);
    assert.equal(site.serving(), 'aa');
  });

  it('changes nothing when there is no previous revision, or when it does not answer', async () => {
    const site = cloud();
    const none = await site.rollBack();
    assert.equal(none.status, 'failure');
    assert.match(none.output, /::error::There is no previous revision to roll back to/);
    assert.deepEqual(none.moves, []);

    await site.deploy('b');
    site.change({ broken: [{ service: WEB, build: commit('a'), path: '/login' }] });
    const silent = await site.rollBack();
    assert.equal(silent.status, 'failure');
    assert.match(silent.output, /::error::The previous revisions \(academiapath-api-00001-old, academiapath-web-00001-old\) do not answer\. Nothing was changed\./);
    assert.deepEqual(silent.moves, []);
    assert.equal(site.serving(), 'bb');
  });

  it('runs only by hand, only on main, and never at the same time as a deployment', () => {
    const triggers = rollback.text.slice(rollback.text.indexOf('\non:\n'), rollback.text.indexOf('\nconcurrency:\n'));
    assert.match(triggers, /workflow_dispatch:/);
    assert.doesNotMatch(triggers, /push|schedule|pull_request/);
    assert.ok(rollback.text.includes("if: github.ref == 'refs/heads/main'"));
    const group = (text: string) => /\nconcurrency:\n(?: {2}.*\n)+/.exec(text)?.[0];
    assert.equal(group(rollback.text), group(deployment.text));
    for (const name of ['PROJECT_NUMBER', 'REGION', 'API_SERVICE', 'WEB_SERVICE']) assert.equal(rollback.env[name], deployment.env[name], name);
    assert.deepEqual([...rollback.text.matchAll(/secrets\.(\w+)/g)].map((match) => match[1]), ['GCP_SA_KEY'], 'the same credential as a deployment, nothing else');
  });
});

describe('seed-demo.yml: seeds only when main is what serves (AP-OPS-10)', options, () => {
  it('refuses after a failed deployment or a rollback, when an earlier build serves', async () => {
    const site = cloud();
    const seed = load('seed-demo.yml');
    const check = { ...seed, steps: seed.steps.filter((step) => step.name === 'Use the image of the release that is running') };
    assert.equal(check.steps.length, 1);
    assert.equal((await site.deploy('b')).status, 'success');
    assert.equal((await site.run(check, 'b')).status, 'success');
    site.change({ broken: [{ service: API, build: commit('c'), path: '/api/v1/ready' }] });
    assert.equal((await site.deploy('c')).status, 'failure');
    const refused = await site.run(check, 'c');
    assert.equal(refused.status, 'failure');
    assert.match(refused.output, /The API serves build b{40}, but main is c{40}\. Seed only after the deployment of main has succeeded\./);
  });
});
