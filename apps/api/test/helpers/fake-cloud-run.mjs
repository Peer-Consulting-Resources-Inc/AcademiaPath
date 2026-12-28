/**
 * AP-OPS-10: stand-ins for `gcloud` and `curl`, for running deploy.yml and rollback.yml against an imaginary Cloud Run.
 * Run as `node fake-cloud-run.mjs gcloud|curl …`; the state is the JSON file in FAKE_CLOUD. Plain JavaScript, so that each
 * call starts quickly.
 *
 * Traffic follows gcloud's own rules: --no-traffic pins the traffic to the latest ready revision and is refused for a new
 * service, --tag moves the tag to the new revision, update-traffic replaces the shares and keeps the other tags, and a tag
 * on a revision that never started blocks every traffic change. A flag that is not known here is an error.
 */
import { readFileSync, writeFileSync } from 'node:fs';

const [tool, ...argv] = process.argv.slice(2);
const file = process.env.FAKE_CLOUD;
const state = JSON.parse(readFileSync(file, 'utf8'));
const save = () => writeFileSync(file, JSON.stringify(state));
const stop = (code, message) => {
  save();
  if (message) process.stderr.write(`${message}\n`);
  process.exit(code);
};
const words = argv.filter((arg) => !arg.startsWith('--'));
const flags = Object.fromEntries(argv.filter((arg) => arg.startsWith('--')).map((arg) => (arg.includes('=') ? [arg.slice(2, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg.slice(2), true])));
const known = (...names) => {
  for (const name of Object.keys(flags)) if (!names.includes(name)) stop(2, `ERROR: (gcloud) unrecognized arguments: --${name}`);
  if (flags.region !== 'us-central1') stop(2, 'ERROR: (gcloud) --region is missing');
};
const address = (service, tag) => `https://${tag ? `${tag}---` : ''}${service}-q2w3e4r5ta-uc.a.run.app`;

/** What Cloud Run reports for the settings in spec.traffic; unchanged while a target never started. */
const route = (service, name) => {
  const revision = (target) => (target.latestRevision ? service.status.latestReadyRevisionName : target.revisionName);
  const blocked = service.spec.traffic.find((target) => !state.revisions[revision(target)]?.ready);
  if (blocked) return `Revision '${revision(blocked)}' is not ready and cannot serve traffic.`;
  service.status.traffic = service.spec.traffic.map((target) => ({ ...target, revisionName: revision(target), ...(target.tag ? { url: address(name, target.tag) } : {}) }));
  return undefined;
};

if (tool === 'gcloud') {
  const command = words.join(' ');
  state.calls.push(command);
  if (state.fail?.gcloud?.[command] > 0) {
    state.fail.gcloud[command] -= 1;
    stop(1, `ERROR: (gcloud) ${command}: the request failed`);
  }
  if (command === 'auth configure-docker us-central1-docker.pkg.dev') stop(0);
  if (command === 'run jobs deploy academiapath-migrate') {
    if (flags['execute-now'] !== true || flags.wait === undefined) stop(2, 'the migrations must run and be waited for');
    stop(0);
  }
  if (command === 'run services list') {
    known('region', 'filter', 'format');
    const name = flags.filter.replace('metadata.name=', '');
    if (state.services[name]) process.stdout.write(`${name}\n`);
    stop(0);
  }
  const name = words.at(-1);
  if (command === `run services describe ${name}`) {
    known('region', 'format');
    if (!state.services[name]) stop(1, `ERROR: (gcloud.run.services.describe) Cannot find service [${name}]`);
    if (flags.format === 'json') process.stdout.write(JSON.stringify(state.services[name]));
    else if (flags.format === 'value(spec.template.spec.containers[0].image)') process.stdout.write(`${state.services[name].spec.template.spec.containers[0].image}\n`);
    else stop(2, `unknown format ${flags.format}`);
    stop(0);
  }
  if (command === `run deploy ${name}`) {
    state.deploys.push({ service: name, flags });
    if (!state.services[name]) {
      if (flags['no-traffic']) stop(1, 'ERROR: (gcloud.run.deploy) --no-traffic not supported when creating a new service.');
      state.services[name] = { metadata: { name, annotations: {} }, spec: { traffic: [{ latestRevision: true, percent: 100 }] }, status: { url: address(name), traffic: [] } };
    }
    const service = state.services[name];
    const revision = `${name}-${String(Object.keys(state.revisions).length + 1).padStart(5, '0')}-new`;
    const ready = state.fail?.start !== name;
    state.revisions[revision] = { service: name, build: process.env.GITHUB_SHA, ready };
    if (flags['no-traffic']) service.spec.traffic = service.spec.traffic.map(({ latestRevision, ...target }) => (latestRevision && target.percent ? { ...target, revisionName: service.status.latestReadyRevisionName } : { ...target, ...(latestRevision ? { latestRevision } : {}) }));
    if (flags.tag) service.spec.traffic = [...service.spec.traffic.filter((target) => target.tag !== flags.tag), { revisionName: revision, tag: flags.tag }];
    service.spec.template = { spec: { containers: [{ image: flags.image }] } };
    if (!ready) stop(1, `ERROR: (gcloud.run.deploy) Revision '${revision}' is not ready and cannot serve traffic. The container failed to start.`);
    service.status.latestReadyRevisionName = revision;
    route(service, name);
    stop(0, `Service [${name}] revision [${revision}] has been deployed.`);
  }
  if (command === `run services update-traffic ${name}`) {
    known('region', 'to-revisions', 'update-tags', 'remove-tags');
    const service = state.services[name];
    const [revision, percent] = flags['to-revisions'].split('=');
    if (percent !== '100' || !state.revisions[revision]) stop(1, `ERROR: (gcloud) bad target ${flags['to-revisions']}`);
    const moved = Object.fromEntries((flags['update-tags'] ?? '').split(',').filter(Boolean).map((entry) => entry.split('=')));
    const gone = [...(flags['remove-tags'] ?? '').split(','), ...Object.keys(moved)];
    service.spec.traffic = [
      { revisionName: revision, percent: 100 },
      ...service.spec.traffic.filter((target) => target.tag && !gone.includes(target.tag)).map((target) => ({ revisionName: target.revisionName, tag: target.tag })),
      ...Object.entries(moved).map(([tag, target]) => ({ revisionName: target, tag })),
    ];
    if (state.fail?.unanswered === name) {
      // Cloud Run took the change, but gcloud was interrupted before it was in effect.
      state.fail = undefined;
      stop(1, 'ERROR: (gcloud.run.services.update-traffic) the connection was lost');
    }
    const blocked = route(service, name);
    stop(blocked ? 1 : 0, blocked && `ERROR: (gcloud.run.services.update-traffic) ${blocked}`);
  }
  stop(2, `ERROR: (gcloud) not known here: ${command}`);
}

if (tool === 'curl') {
  const url = new URL(argv.at(-1));
  const [, tag, name] = /^(?:([a-z]+)---)?(academiapath-(?:api|web))-/.exec(url.hostname) ?? [];
  /** The revision behind an address, and what it answers: a web revision forwards /api/ to the API's public address. */
  const behind = (service, wanted) => state.services[service]?.status.traffic.find((target) => (wanted ? target.tag === wanted : target.percent === 100))?.revisionName;
  const revision = behind(name, tag);
  const { service, build } = state.revisions[revision] ?? {};
  const api = service === 'academiapath-api' ? revision : behind('academiapath-api');
  const answers = {
    '/api/v1/health': () => ({ status: 'ok' }),
    '/api/v1/ready': () => ({ status: 'ready', buildSha: state.revisions[api].build, checks: { database: 'ok' } }),
    ...(service === 'academiapath-web' ? { '/login': () => '<html>' } : {}),
  };
  const broken = (state.broken ?? []).some((rule) => rule.service === service && rule.build === build && rule.path === url.pathname && (rule.tagged === undefined || rule.tagged === Boolean(tag)) && (!rule.apiBuild || rule.apiBuild === state.revisions[api]?.build));
  state.requests.push(`${revision ?? 'nothing'} ${url.pathname}`);
  if (!revision || broken || !answers[url.pathname]) stop(22, `curl: (22) The requested URL returned error: ${revision ? 503 : 404}`);
  if (!argv.includes('--output')) process.stdout.write(JSON.stringify(answers[url.pathname]()));
  stop(0);
}
stop(2, `unknown tool ${tool}`);
