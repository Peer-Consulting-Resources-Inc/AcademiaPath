/**
 * AP-SCORM-02 the pure rules of SCORM playback (no database): what the inspection hands over for serving, the safety of
 * requested paths, content types and byte ranges, where the runtime script goes into a page, the SCORM 1.2 and 2004 data
 * models with their error codes, status, score and time, and the served runtime script itself, run in a made-up window.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { inflateRawSync } from 'node:zlib';
import { checkValue, readValue, RECORDS_MAX_CHARS, SCORM_MODELS, type ScormModelVersion, type ScormState } from '../../src/scorm/data-model.js';
import { inspectForPlayback } from '../../src/scorm/inspect.js';
import { SCORM_LIMITS } from '../../src/scorm/limits.js';
import { contentTypeOf, injectRuntime, parseRange, requestedKey } from '../../src/scorm/playback.js';
import { NAME_PREFIX, runtimeScript } from '../../src/scorm/runtime-script.js';
import { applyValues, formatTime, initialElements, parseTime, scoreOf, statusOf, takeSession } from '../../src/scorm/tracking.js';
import { buildZip, manifest12, SCORM_FIXTURES, type ScormFixture } from '../helpers/scorm.js';

const check = (version: ScormModelVersion, element: string, value: string, state: ScormState = {}) => checkValue(SCORM_MODELS[version], state, element, value, RECORDS_MAX_CHARS);
const read = (version: ScormModelVersion, element: string, state: ScormState = {}) => readValue(SCORM_MODELS[version], state, element);

describe('SCORM playback plan and paths (unit)', () => {
  it('locates every file in the stored zip and lists the items to open, in order', async () => {
    const zip = SCORM_FIXTURES.scorm12Multi();
    const { report, plan } = await inspectForPlayback(zip);
    assert.equal(report.status, 'valid');
    assert.deepEqual(
      plan!.items.map(({ id, title, path, query }) => [id, title, path, query]),
      [
        ['ITEM-1', 'Lesson 1: Project charter', 'lessons/lesson1.html', ''],
        ['ITEM-2', 'Lesson 2: Stakeholders', 'lessons/lesson2.html', '?section=2'],
        ['ITEM-3', 'Final quiz', 'quiz/quiz.html', ''],
      ],
    );
    const script = plan!.files.find((file) => file.path === 'shared/api.js')!;
    const bytes = zip.subarray(script.offset, script.offset + script.compressedSize);
    assert.equal((script.method === 8 ? inflateRawSync(bytes) : bytes).toString(), 'function findAPI(win) { return win.API; }');
  });

  it('reads the mastery score and launch data of a SCORM 1.2 item and leaves hidden items out', async () => {
    const manifest = manifest12({
      items: [
        { id: 'A', title: 'Quiz', ref: 'R', parameters: '?lang=en#start' },
        { id: 'B', title: 'Hidden', ref: 'R', visible: false },
      ],
      resources: [{ id: 'R', title: '', href: 'index.html?x=1' , files: ['index.html'] }],
    }).replace('<title>Quiz</title>', '<title>Quiz</title><adlcp:masteryscore>80</adlcp:masteryscore><adlcp:datafromlms>level=2</adlcp:datafromlms>');
    const { plan } = await inspectForPlayback(buildZip([{ name: 'imsmanifest.xml', data: manifest }, { name: 'index.html', data: '<p>x</p>' }]));
    assert.deepEqual(plan!.items, [{ id: 'A', title: 'Quiz', scormType: 'sco', path: 'index.html', query: '?x=1&lang=en', fragment: '#start', masteryScore: 80, launchData: 'level=2' }]);
  });

  it('gives no plan for an unsafe archive: traversal, absolute paths, symlinks, too many files, too large unpacked', async () => {
    const expected: Array<[ScormFixture, string]> = [
      ['pathTraversal', 'SCORM_PATH_TRAVERSAL'],
      ['absolutePath', 'SCORM_PATH_ABSOLUTE'],
      ['symlink', 'SCORM_ENTRY_SYMLINK'],
      ['tooManyEntries', 'SCORM_ARCHIVE_TOO_MANY_ENTRIES'],
      ['zipBombTotal', 'SCORM_ARCHIVE_TOO_LARGE'],
      ['caseCollision', 'SCORM_PATH_COLLISION'],
      ['unsupportedVersion', 'SCORM_VERSION_UNSUPPORTED'],
      ['commonCartridge', 'SCORM_COMMON_CARTRIDGE'],
    ];
    for (const [fixture, code] of expected) {
      const { report, plan } = await inspectForPlayback(SCORM_FIXTURES[fixture]());
      assert.equal(plan, null, fixture);
      assert.equal(report.status, 'invalid', fixture);
      assert.ok(report.issues.some((issue) => issue.severity === 'error' && issue.code === code), `${fixture}: ${code}`);
    }
    assert.equal(SCORM_LIMITS.maxEntries, 10_000);
    assert.equal(SCORM_LIMITS.maxTotalBytes, 250 * 1024 * 1024);
  });

  it('never turns a requested path into anything but a file name of the package', () => {
    assert.equal(requestedKey('Lessons/One.HTML'), 'lessons/one.html', 'letter case is forgiven, as on Windows');
    for (const path of ['../secret', 'a/../../b', '/etc/passwd', 'C:/x', 'a\\b', 'a//b', './a', '', 'a/', 'a\u0000b']) assert.equal(requestedKey(path), null, JSON.stringify(path));
  });

  it('takes the content type from the extension and one byte range at a time', () => {
    assert.equal(contentTypeOf('a/index.HTML'), 'text/html');
    assert.equal(contentTypeOf('a/app.js'), 'text/javascript');
    assert.equal(contentTypeOf('a/run.exe'), 'application/octet-stream');
    assert.equal(contentTypeOf('a/README'), 'application/octet-stream');
    assert.deepEqual(parseRange('bytes=2-5', 10), { start: 2, end: 5 });
    assert.deepEqual(parseRange('bytes=8-', 10), { start: 8, end: 9 });
    assert.deepEqual(parseRange('bytes=-3', 10), { start: 7, end: 9 });
    assert.deepEqual(parseRange('bytes=0-999', 10), { start: 0, end: 9 });
    assert.equal(parseRange('bytes=10-', 10), 'invalid');
    for (const header of [undefined, 'bytes=-', 'bytes=1-2,4-5', 'items=1-2']) assert.equal(parseRange(header, 10), null, header);
  });

  it('adds the runtime first in the head, whatever the page starts with, and keeps its encoding', () => {
    const tag = '<script src="/r.js"></script>';
    const inject = (page: string) => injectRuntime(Buffer.from(page), '/r.js').toString();
    assert.equal(inject('<!doctype html><html lang="es"><head><meta charset="utf-8"><script>a()</script>'), `<!doctype html><html lang="es"><head>${tag}<meta charset="utf-8"><script>a()</script>`);
    assert.equal(inject('<!-- <head> --><HTML><HEAD profile="x"><title>é</title>'), `<!-- <head> --><HTML><HEAD profile="x">${tag}<title>é</title>`);
    assert.equal(inject('<html><body>x'), `<html>${tag}<body>x`);
    assert.equal(inject('<script>go()</script>'), `${tag}<script>go()</script>`);
    assert.equal(inject('<html><header>x'), `<html>${tag}<header>x`, '<header> is not <head>');
    assert.equal(inject('<!-- never closed <head>'), `${tag}<!-- never closed <head>`);
    assert.equal(inject(''), tag);
    const latin1 = Buffer.from('<head><title>caf\xe9</title>', 'latin1');
    assert.equal(injectRuntime(latin1, '/r.js').toString('latin1'), `<head>${tag}<title>caf\xe9</title>`);
    const wide = Buffer.from('\ufeff<html><head><p>ñ', 'utf16le');
    assert.equal(injectRuntime(wide, '/r.js').toString('utf16le'), `\ufeff<html><head>${tag}<p>ñ`);
    assert.equal(injectRuntime(Buffer.from(wide).swap16(), '/r.js').toString('utf16le'), `\ufeff<html><head>${tag}<p>ñ`);
  });
});

describe('SCORM data models and error codes (unit)', () => {
  it('SCORM 1.2: accepts the allowed values and refuses the rest with the 1.2 codes', () => {
    const is = (element: string, value: string, code: string, state?: ScormState) => assert.equal(check('scorm_1_2', element, value, state), code, `${element}=${value.slice(0, 30)}`);
    for (const status of ['passed', 'completed', 'failed', 'incomplete', 'browsed']) is('cmi.core.lesson_status', status, '0');
    is('cmi.core.lesson_status', 'not attempted', '405');
    is('cmi.core.lesson_status', 'Passed', '405');
    is('cmi.core.lesson_location', 'x'.repeat(255), '0');
    is('cmi.core.lesson_location', 'x'.repeat(256), '405');
    is('cmi.suspend_data', 'x'.repeat(4096), '0');
    is('cmi.suspend_data', 'x'.repeat(4097), '405');
    for (const value of ['0', '85.5', '100', '']) is('cmi.core.score.raw', value, '0');
    for (const value of ['101', '-1', 'abc', '1e2', ' 5']) is('cmi.core.score.raw', value, '405');
    is('cmi.core.session_time', '0001:02:03.45', '0');
    is('cmi.core.session_time', '1:02:03', '405');
    is('cmi.core.session_time', 'PT5M', '405');
    for (const value of ['suspend', 'logout', 'time-out', '']) is('cmi.core.exit', value, '0');
    is('cmi.core.exit', 'normal', '405');
    for (const element of ['cmi.core.student_id', 'cmi.core.student_name', 'cmi.core.credit', 'cmi.core.entry', 'cmi.core.total_time', 'cmi.core.lesson_mode', 'cmi.launch_data', 'cmi.student_data.mastery_score']) is(element, 'x', '403');
    is('cmi.core._children', 'x', '402');
    is('cmi.objectives._count', '1', '402');
    is('cmi.comments', 'x', '401');
    is('cmi.student_preference.audio', '1', '401');
    for (const element of ['cmi.nothing', 'cmi.location', 'document.cookie', '__proto__', 'constructor', '']) is(element, 'x', '201');
  });

  it('SCORM 2004: accepts the allowed values and refuses the rest with the 2004 codes', () => {
    const is = (element: string, value: string, code: string, state?: ScormState) => assert.equal(check('scorm_2004', element, value, state), code, `${element}=${value.slice(0, 30)}`);
    for (const value of ['completed', 'incomplete', 'not attempted', 'unknown']) is('cmi.completion_status', value, '0');
    is('cmi.completion_status', 'passed', '406');
    is('cmi.success_status', 'passed', '0');
    is('cmi.success_status', 'completed', '406');
    is('cmi.score.scaled', '-0.5', '0');
    is('cmi.score.scaled', '1.01', '407');
    is('cmi.score.scaled', 'high', '406');
    is('cmi.score.raw', '340', '0');
    is('cmi.progress_measure', '0.4', '0');
    is('cmi.progress_measure', '-0.1', '407');
    is('cmi.location', 'x'.repeat(1000), '0');
    is('cmi.location', 'x'.repeat(1001), '406');
    is('cmi.suspend_data', 'x'.repeat(64_000), '0');
    is('cmi.suspend_data', 'x'.repeat(64_001), '406');
    for (const value of ['PT1H2M3.45S', 'P1DT2H', 'PT0S']) is('cmi.session_time', value, '0');
    for (const value of ['P', 'PT', '00:01:02', 'PT1.5H']) is('cmi.session_time', value, '406');
    is('cmi.exit', 'normal', '0');
    is('cmi.exit', 'later', '406');
    for (const element of ['cmi.learner_id', 'cmi.learner_name', 'cmi.credit', 'cmi.mode', 'cmi.entry', 'cmi.total_time', 'cmi.launch_data', 'cmi.scaled_passing_score', 'cmi._version']) is(element, 'x', '404');
    is('cmi.score._children', 'x', '404');
    is('cmi.learner_preference.language', 'es', '402');
    is('adl.nav.request', 'continue', '402');
    for (const element of ['cmi.core.lesson_status', 'cmi.bogus', 'constructor']) is(element, 'x', '401');
  });

  it('interactions and objectives grow one by one and stay under the size cap', () => {
    assert.equal(check('scorm_1_2', 'cmi.interactions.0.id', 'Q1'), '0');
    assert.equal(check('scorm_1_2', 'cmi.interactions.1.id', 'Q2'), '201', 'not the next index');
    assert.equal(check('scorm_1_2', 'cmi.interactions.1.id', 'Q2', { 'cmi.interactions.0.id': 'Q1' }), '0');
    assert.equal(check('scorm_1_2', 'cmi.interactions.00.id', 'Q1'), '201');
    assert.equal(check('scorm_2004', 'cmi.interactions.1.id', 'Q2'), '351');
    assert.equal(check('scorm_2004', 'cmi.interactions.0.type', 'choice'), '408', 'the identifier comes first');
    assert.equal(check('scorm_2004', 'cmi.interactions.0.type', 'choice', { 'cmi.interactions.0.id': 'Q1' }), '0');
    assert.equal(check('scorm_2004', 'cmi.interactions.0.objectives.0.id', 'O1', { 'cmi.interactions.0.id': 'Q1' }), '0');
    const full: ScormState = { 'cmi.interactions.0.id': 'Q1' };
    for (let at = 0; at < 40; at += 1) full[`cmi.interactions.0.correct_responses.${at}.pattern`] = 'x'.repeat(5000);
    assert.equal(check('scorm_2004', 'cmi.interactions.0.learner_response', 'a', full), '351', 'the record is full');
    assert.equal(check('scorm_1_2', 'cmi.interactions.0.student_response', 'a', full), '101');
  });

  it('reads: values, collections, unset, write-only, unsupported and unknown elements', () => {
    const state = { 'cmi.core.lesson_location': 'page-3', 'cmi.objectives.0.id': 'O1' };
    assert.deepEqual(read('scorm_1_2', 'cmi.core.lesson_location', state), ['0', 'page-3']);
    assert.deepEqual(read('scorm_1_2', 'cmi.objectives._count', state), ['0', '1']);
    assert.deepEqual(read('scorm_1_2', 'cmi.interactions._count', state), ['0', '0']);
    assert.deepEqual(read('scorm_1_2', 'cmi.core.score._children'), ['0', 'raw,min,max']);
    assert.match(read('scorm_1_2', 'cmi.core._children')[1], /^student_id,student_name,lesson_location,credit,lesson_status,entry,score,total_time,lesson_mode,exit,session_time$/);
    assert.deepEqual(read('scorm_1_2', 'cmi.core.session_time', state), ['404', '']);
    assert.deepEqual(read('scorm_1_2', 'cmi.comments', state), ['401', '']);
    assert.deepEqual(read('scorm_1_2', 'cmi.core.lesson_location._children', state), ['202', '']);
    assert.deepEqual(read('scorm_1_2', 'cmi.core._count', state), ['203', '']);
    assert.deepEqual(read('scorm_1_2', 'cmi.whatever', state), ['201', '']);
    assert.deepEqual(read('scorm_2004', 'cmi.location'), ['403', '']);
    assert.deepEqual(read('scorm_2004', 'cmi.exit'), ['405', '']);
    assert.deepEqual(read('scorm_2004', 'cmi._version'), ['0', '1.0']);
    assert.deepEqual(read('scorm_2004', 'cmi.interactions._children')[0], '0');
    assert.deepEqual(read('scorm_2004', 'cmi.nope'), ['401', '']);
  });

  it('applies good values, returns refused ones with their code and leaves what was stored alone', () => {
    const stored = { data: { 'cmi.core.lesson_location': 'p1' }, records: {} };
    const result = applyValues('scorm_1_2', stored, [
      { element: 'cmi.core.lesson_location', value: 'p2' },
      { element: 'cmi.core.student_id', value: 'someone else' },
      { element: 'cmi.core.score.raw', value: '200' },
      { element: 'cmi.interactions.0.id', value: 'Q1' },
    ]);
    assert.deepEqual(result, {
      data: { 'cmi.core.lesson_location': 'p2' },
      records: { 'cmi.interactions.0.id': 'Q1' },
      rejected: [
        { element: 'cmi.core.student_id', errorCode: '403' },
        { element: 'cmi.core.score.raw', errorCode: '405' },
      ],
    });
    assert.deepEqual(stored, { data: { 'cmi.core.lesson_location': 'p1' }, records: {} });
  });
});

describe('SCORM status, score and time (unit)', () => {
  it('scales the score: scaled first, then raw over max, within 0 and the full score', () => {
    const score12 = (raw?: string, max?: string) => scoreOf('scorm_1_2', { ...(raw === undefined ? {} : { 'cmi.core.score.raw': raw }), ...(max === undefined ? {} : { 'cmi.core.score.max': max }) });
    assert.equal(score12('85'), 8500, 'without a maximum the raw score is a percentage');
    assert.equal(score12('15', '20'), 7500);
    assert.equal(score12('25', '20'), 10_000);
    assert.equal(score12(), null);
    assert.equal(score12(''), null);
    assert.equal(score12('5', '0'), null);
    assert.equal(scoreOf('scorm_2004', { 'cmi.score.scaled': '0.9', 'cmi.score.raw': '10', 'cmi.score.max': '100' }), 9000);
    assert.equal(scoreOf('scorm_2004', { 'cmi.score.scaled': '-0.4' }), 0);
    assert.equal(scoreOf('scorm_2004', { 'cmi.score.raw': '30', 'cmi.score.max': '40' }), 7500);
  });

  it('decides the status from what the package reported, or at its end when it reported nothing', () => {
    const status12 = (value: string | undefined, options: { ended: boolean; masteryScore?: number }, raw?: string) =>
      statusOf('scorm_1_2', { ...(value === undefined ? {} : { 'cmi.core.lesson_status': value }), ...(raw === undefined ? {} : { 'cmi.core.score.raw': raw }) }, options);
    assert.equal(status12('incomplete', { ended: true }), 'in_progress');
    assert.equal(status12('completed', { ended: false }), 'completed');
    assert.equal(status12('browsed', { ended: true }), 'completed');
    assert.equal(status12(undefined, { ended: false }), 'in_progress');
    assert.equal(status12(undefined, { ended: true }), 'completed');
    assert.equal(status12('completed', { ended: true, masteryScore: 80 }, '79'), 'failed');
    assert.equal(status12('completed', { ended: true, masteryScore: 80 }, '80'), 'passed');
    assert.equal(status12('incomplete', { ended: true, masteryScore: 80 }, '95'), 'in_progress');
    const status2004 = (completion: string | undefined, success: string | undefined, ended: boolean) =>
      statusOf('scorm_2004', { ...(completion ? { 'cmi.completion_status': completion } : {}), ...(success ? { 'cmi.success_status': success } : {}) }, { ended });
    assert.equal(status2004('incomplete', 'passed', true), 'in_progress');
    assert.equal(status2004('completed', undefined, false), 'completed');
    assert.equal(status2004('completed', 'failed', false), 'failed');
    assert.equal(status2004(undefined, 'passed', false), 'passed');
    assert.equal(status2004(undefined, undefined, true), 'completed');
  });

  it('adds up session time in both formats and keeps session values out of the stored data', () => {
    assert.equal(parseTime('scorm_1_2', '0001:02:03.45'), 372_345);
    assert.equal(parseTime('scorm_2004', 'P1DT1H1M1.5S'), 9_006_150);
    assert.equal(formatTime('scorm_1_2', 372_345), '0001:02:03.45');
    assert.equal(formatTime('scorm_2004', 372_345), 'PT1H2M3.45S');
    assert.equal(parseTime('scorm_2004', undefined), null);
    assert.deepEqual(takeSession('scorm_1_2', { 'cmi.core.session_time': '00:00:10', 'cmi.core.exit': 'suspend', 'cmi.suspend_data': 'a' }), { data: { 'cmi.suspend_data': 'a' }, sessionCentiseconds: 1000, exit: 'suspend' });
  });

  it('starts a package without the student’s name or account id, resuming when there is something to resume', () => {
    const facts = { learnerId: 'opaque', mode: 'normal' as const, resumed: true, totalCentiseconds: 6000, launchData: null, masteryScore: null, data: { 'cmi.location': 'p2', 'cmi.learner_name': 'forged' }, records: {} };
    const elements = initialElements('scorm_2004', facts);
    assert.equal(elements['cmi.entry'], 'resume');
    assert.equal(elements['cmi.location'], 'p2');
    assert.equal(elements['cmi.learner_id'], 'opaque');
    assert.equal(elements['cmi.learner_name'], '');
    assert.equal(elements['cmi.total_time'], 'PT0H1M0S');
    assert.equal(initialElements('scorm_1_2', { ...facts, resumed: false })['cmi.core.entry'], 'ab-initio');
    assert.equal(initialElements('scorm_1_2', { ...facts, mode: 'review' })['cmi.core.credit'], 'no-credit');
  });
});

// ---- The served script, in a made-up window ----

type Message = { type: string; token: string; values?: Array<{ element: string; value: string }>; finish?: boolean; commit?: boolean; phase?: string };
type Api = Record<string, (...args: unknown[]) => string>;

function openWindow(version: ScormModelVersion, name: string) {
  const messages: Message[] = [];
  const listeners: Record<string, Array<(event: unknown) => void>> = {};
  const player = { postMessage: (message: Message) => void messages.push(structuredClone(message)) };
  const window: Record<string, unknown> = {
    name,
    parent: player,
    top: player,
    addEventListener: (type: string, listener: (event: unknown) => void) => (listeners[type] ??= []).push(listener),
    removeEventListener: () => {},
    dispatchEvent: (event: Event) => {
      fire(event.type, event);
      return true;
    },
  };
  const document = { currentScript: { src: 'https://lms.example/api/v1/scorm-content/TOKEN/~academiapath/runtime.js' }, dispatchEvent: () => true };
  const timers: Array<() => void> = [];
  const fire = (type: string, event: unknown = {}) => listeners[type]?.forEach((listener) => listener(event));
  const context = vm.createContext({ window, document, URL, Event, Object, JSON, String, Number, Array, setTimeout: (run: () => void) => timers.push(run), clearTimeout: () => {} });
  vm.runInContext(runtimeScript(version), context);
  return { window, messages, fire, player, api: (version === 'scorm_1_2' ? window.API : window.API_1484_11) as Api };
}

const handedOver = (elements: ScormState, extra: object = {}) => NAME_PREFIX + JSON.stringify({ token: 'TOKEN', elements, phase: 'idle', review: false, ...extra });

describe('SCORM runtime script (unit, made-up window)', () => {
  it('SCORM 1.2: answers from the values handed over, checks like the API and sends what was set', () => {
    const { api, messages, window } = openWindow('scorm_1_2', handedOver({ 'cmi.core.lesson_location': 'p4', 'cmi.core.entry': 'resume' }));
    assert.equal(api.LMSGetValue!('cmi.core.lesson_location'), '');
    assert.equal(api.LMSGetLastError!(), '301');
    assert.equal(api.LMSInitialize!(''), 'true');
    assert.equal(api.LMSInitialize!(''), 'false');
    assert.equal(api.LMSGetValue!('cmi.core.lesson_location'), 'p4');
    assert.equal(api.LMSSetValue!('cmi.core.student_id', 'x'), 'false');
    assert.equal(api.LMSGetLastError!(), '403');
    assert.equal(api.LMSGetErrorString!('403'), 'Element is read only');
    assert.equal(api.LMSSetValue!('cmi.core.score.raw', 90), 'true');
    assert.equal(api.LMSGetValue!('cmi.core.score.raw'), '90');
    assert.equal(api.LMSCommit!(''), 'true');
    assert.deepEqual(messages.at(-1), { type: 'save', values: [{ element: 'cmi.core.score.raw', value: '90' }], finish: false, commit: true, phase: 'running', academiapathScorm: 1, token: 'TOKEN' });
    assert.equal(api.LMSSetValue!('cmi.core.lesson_status', 'completed'), 'true');
    assert.equal(api.LMSFinish!(''), 'true');
    assert.equal(messages.at(-1)!.finish, true);
    assert.equal(api.LMSSetValue!('cmi.core.lesson_status', 'failed'), 'false');
    // The next page of the package in the same frame goes on from the same values.
    assert.equal(JSON.parse(String(window.name).slice(NAME_PREFIX.length)).elements['cmi.core.score.raw'], '90');
  });

  it('SCORM 2004: the same with its own names and codes', () => {
    const { api, messages, window } = openWindow('scorm_2004', handedOver({ 'cmi.entry': 'ab-initio' }));
    assert.equal(window.API, undefined);
    assert.equal(api.SetValue!('cmi.location', 'a'), 'false');
    assert.equal(api.GetLastError!(), '132');
    assert.equal(api.Initialize!(''), 'true');
    assert.equal(api.Initialize!(''), 'false');
    assert.equal(api.GetLastError!(), '103');
    assert.equal(api.GetValue!('cmi.location'), '');
    assert.equal(api.GetLastError!(), '403');
    assert.equal(api.SetValue!('cmi.score.scaled', '2'), 'false');
    assert.equal(api.GetLastError!(), '407');
    assert.equal(api.SetValue!('cmi.score.scaled', '0.8'), 'true');
    assert.equal(api.Terminate!(''), 'true');
    assert.deepEqual(messages.at(-1)!.values, [{ element: 'cmi.score.scaled', value: '0.8' }]);
    assert.equal(api.GetValue!('cmi.location'), '');
    assert.equal(api.GetLastError!(), '123');
  });

  it('another page of the package goes on from what was set just before it opened, committed or not', () => {
    const first = openWindow('scorm_1_2', handedOver({}));
    first.api.LMSInitialize!('');
    first.api.LMSSetValue!('cmi.core.lesson_location', '2');
    // The page's own handler, registered after the runtime's.
    (first.window.addEventListener as (type: string, listener: () => void) => void)('beforeunload', () => void first.api.LMSSetValue!('cmi.suspend_data', 'a'));
    assert.equal(first.messages.length, 0);
    first.fire('beforeunload');
    assert.deepEqual(first.messages.flatMap(({ values }) => values!.map(({ value }) => value)), ['2', 'a']);
    // Once the page is being left it can no longer be heard: the next page sends that.
    (first.window.addEventListener as (type: string, listener: () => void) => void)('pagehide', () => void first.api.LMSSetValue!('cmi.core.lesson_status', 'completed'));
    first.fire('pagehide', { isTrusted: true });
    assert.equal(first.messages.length, 2);
    const next = openWindow('scorm_1_2', String(first.window.name));
    assert.deepEqual(next.messages.map(({ values, finish }) => ({ values, finish })), [{ values: [{ element: 'cmi.core.lesson_status', value: 'completed' }], finish: false }]);
    assert.equal(openWindow('scorm_1_2', String(next.window.name)).messages.length, 0, 'once only');
    assert.deepEqual([next.api.LMSGetValue!('cmi.core.lesson_location'), next.api.LMSGetValue!('cmi.suspend_data')], ['2', 'a']);
  });

  it('asked to leave, the page and the pages inside it run their handlers for that and report before the player closes', () => {
    const { api, fire, player, messages, window } = openWindow('scorm_2004', handedOver({}));
    const ask = { academiapathScorm: 1, type: 'leave', token: 'TOKEN' };
    const toInner: Message[] = [];
    const inner = { closed: false, postMessage: (message: Message) => void toInner.push(message) };
    fire('message', { source: inner, data: { academiapathScorm: 1, type: 'hello', token: 'TOKEN' } });
    api.Initialize!('');
    (window.addEventListener as (type: string, listener: () => void) => void)('unload', () => {
      api.SetValue!('cmi.completion_status', 'completed');
      api.Terminate!('');
    });
    fire('message', { source: inner, data: ask });
    fire('message', { source: player, data: { ...ask, token: 'OTHER' } });
    assert.equal(messages.length, 0, 'only the player can ask');
    fire('message', { source: player, data: ask });
    assert.deepEqual(messages.map(({ type, values, finish }) => [type, values!.length, finish]), [
      ['save', 1, false],
      ['save', 0, true],
    ]);
    assert.equal(toInner.at(-1)!.type, 'leave');
    // A last value from the page inside, which is already gone, still counts; then the player is told.
    fire('message', { source: null, data: { academiapathScorm: 1, type: 'save', token: 'TOKEN', values: [{ element: 'cmi.location', value: '9' }], finish: false, commit: false, phase: 'ended' } });
    fire('message', { source: inner, data: { academiapathScorm: 1, type: 'left', token: 'TOKEN' } });
    assert.deepEqual(messages.slice(2).map(({ type, values }) => [type, values]), [['save', [{ element: 'cmi.location', value: '9' }]], ['left', undefined]]);
  });

  it('runs unload handlers itself when the player closes, however the page set them: browsers no longer do', () => {
    const calls: string[] = [];
    const first = openWindow('scorm_1_2', handedOver({}));
    const add = first.window.addEventListener as (type: string, listener: unknown) => void;
    const listener = () => void calls.push('listener');
    add('unload', listener);
    add('unload', listener);
    add('unload', { handleEvent: () => void calls.push('object') });
    first.window.onunload = () => void calls.push('property');
    first.fire('message', { source: first.player, data: { academiapathScorm: 1, type: 'leave', token: 'TOKEN' } });
    assert.deepEqual(calls, ['listener', 'object', 'property'], 'each once');
    assert.equal(first.messages.at(-1)!.type, 'left');
  });

  it('accepts the values only from the player and only with this launch’s token, and records nothing in review', () => {
    const { api, fire, player, messages } = openWindow('scorm_2004', '');
    assert.equal(messages[0]!.type, 'hello');
    const state = { academiapathScorm: 1, type: 'state', token: 'TOKEN', elements: { 'cmi.location': 'x' }, phase: 'idle', review: true };
    fire('message', { source: { postMessage() {} }, data: state });
    fire('message', { source: player, data: { ...state, token: 'OTHER' } });
    assert.equal(api.Initialize!(''), 'false', 'no values yet');
    fire('message', { source: player, data: state });
    assert.equal(api.Initialize!(''), 'true');
    assert.equal(api.SetValue!('cmi.location', 'y'), 'true');
    api.Terminate!('');
    assert.equal(messages.filter((message) => message.type === 'save').length, 0);
  });
});
