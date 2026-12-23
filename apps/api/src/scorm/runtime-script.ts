/**
 * AP-SCORM-02 the script served as `~academiapath/runtime.js` and added to every HTML file of a package. It runs in the
 * package's own sandboxed window (an opaque origin: no session, no storage, no access to AcademiaPath's page) and gives
 * the package the API its standard looks for: `API` (SCORM 1.2) or `API_1484_11` (SCORM 2004).
 *
 * - Calls answer at once from the values the player handed over in `window.name`, with the API's own rules: the tables
 *   and functions of data-model.ts are embedded here, never written twice. The API checks every value again.
 * - It talks to the player only with postMessage; every message carries the launch token. Values set are sent shortly
 *   after, and at once on Commit and Finish/Terminate.
 * - Once a sandboxed page is being left, browsers drop what it posts or no longer say who sent it, and Chromium ignores
 *   `unload` handlers altogether. So what is set then goes to the package's next page through `window.name`, and before
 *   the player closes it asks the page to `leave`: the page's own handlers for being left (`unload` too, which are
 *   remembered here) run while it can still answer, and `left` tells the player it is done.
 * - A page inside another page of the package has its own copy: it asks the page around it for the values (and holds
 *   its load events until they arrive), and that page passes its messages on.
 * - Packages look for the API in their own window and in the windows around it. Reading another origin's window fails,
 *   so `window.parent` and `window.opener` are replaced by an object that only offers the same API.
 */
import { checkValue, readValue, RECORDS_MAX_CHARS, SCORM_MODELS, type ScormModelVersion } from './data-model.js';

/** Marks the values in `window.name`, and every message between the player and a package. */
export const NAME_PREFIX = 'academiapath-scorm:';

const ERROR_TEXT: Record<ScormModelVersion, Record<string, string>> = {
  scorm_1_2: {
    0: 'No error',
    101: 'General exception',
    201: 'Invalid argument error',
    202: 'Element cannot have children',
    203: 'Element not an array - cannot have count',
    301: 'Not initialized',
    401: 'Not implemented error',
    402: 'Invalid set value, element is a keyword',
    403: 'Element is read only',
    404: 'Element is write only',
    405: 'Incorrect data type',
  },
  scorm_2004: {
    0: 'No error',
    101: 'General exception',
    102: 'General initialization failure',
    103: 'Already initialized',
    104: 'Content instance terminated',
    112: 'Termination before initialization',
    113: 'Termination after termination',
    122: 'Retrieve data before initialization',
    123: 'Retrieve data after termination',
    132: 'Store data before initialization',
    133: 'Store data after termination',
    142: 'Commit before initialization',
    143: 'Commit after termination',
    201: 'General argument error',
    301: 'General get failure',
    351: 'General set failure',
    401: 'Undefined data model element',
    402: 'Unimplemented data model element',
    403: 'Data model element value not initialized',
    404: 'Data model element is read only',
    405: 'Data model element is write only',
    406: 'Data model element type mismatch',
    407: 'Data model element value out of range',
    408: 'Data model dependency not established',
  },
};

/** The state errors of each call: [before Initialize, after Terminate]; for Initialize: [already running, after Terminate]. */
const PHASE_CODES: Record<ScormModelVersion, Record<'initialize' | 'terminate' | 'get' | 'set' | 'commit', [string, string]>> = {
  scorm_1_2: { initialize: ['101', '101'], terminate: ['301', '301'], get: ['301', '301'], set: ['301', '301'], commit: ['301', '301'] },
  scorm_2004: { initialize: ['103', '104'], terminate: ['112', '113'], get: ['122', '123'], set: ['132', '133'], commit: ['142', '143'] },
};

const cache = new Map<ScormModelVersion, string>();

export function runtimeScript(version: ScormModelVersion): string {
  const known = cache.get(version);
  if (known) return known;
  const script = String.raw`(function () {
'use strict';
var model = ${JSON.stringify(SCORM_MODELS[version])};
var texts = ${JSON.stringify(ERROR_TEXT[version])};
var phaseCodes = ${JSON.stringify(PHASE_CODES[version])};
var checkValue = ${checkValue.toString()};
var readValue = ${readValue.toString()};
var address = new URL(document.currentScript.src);
var token = address.pathname.split('/').slice(-3)[0];
var framed = window.parent !== window;
var up = framed ? window.parent : window.opener;
var upOrigin = framed && window.parent === window.top ? address.origin : '*';
var state = null, phase = 'idle', review = false, fromName = false, error = '0', dirty = {}, timer = 0, held = [], waiting = [], inner = [], leaving = false, gone = false, finishDue = false, asked = null, unloads = [], onunload = null;

function adopt(next) { state = next.elements; phase = next.phase; review = next.review === true; }
function snapshot() { return { token: token, elements: state, phase: phase, review: review }; }
function post(target, origin, message) {
  message.academiapathScorm = 1;
  message.token = token;
  try { target.postMessage(message, origin); } catch (ignored) { /* the window is gone */ }
}
// Kept in window.name, so the next page of the package in this frame goes on from here (and sends what this one no longer could).
function remember() { if (fromName) window.name = '${NAME_PREFIX}' + JSON.stringify(Object.assign(snapshot(), { dirty: dirty, finish: finishDue })); }
function send(finish, commit) {
  if (gone && fromName) { finishDue = finishDue || finish; return; }
  clearTimeout(timer);
  timer = 0;
  var values = Object.keys(dirty).map(function (element) { return { element: element, value: dirty[element] }; });
  dirty = {};
  if (!state || review || !up || (!values.length && !finish && !commit)) return;
  post(up, upOrigin, { type: 'save', values: values, finish: finish, commit: commit, phase: phase });
}

try {
  if (String(window.name).indexOf('${NAME_PREFIX}') === 0) {
    var stored = JSON.parse(window.name.slice(${NAME_PREFIX.length}));
    if (stored.token === token) { adopt(stored); fromName = true; dirty = stored.dirty || {}; send(stored.finish === true, false); remember(); }
  }
} catch (ignored) { /* not ours */ }

window.addEventListener('message', function (event) {
  var data = event.data;
  if (!data || data.academiapathScorm !== 1 || data.token !== token) return;
  if (event.source && event.source === up) {
    if (data.type === 'state' && !state) { adopt(data); release(); }
    else if (data.type === 'leave' && !asked) leave();
    return;
  }
  if (data.type === 'hello' && event.source) {
    if (inner.indexOf(event.source) < 0) inner.push(event.source);
    if (state) post(event.source, '*', Object.assign({ type: 'state' }, snapshot()));
    else waiting.push(event.source);
  } else if (data.type === 'left' && asked) {
    asked = asked.filter(function (source) { return source !== event.source; });
    if (!asked.length) left();
  } else if (data.type === 'save' && state && Array.isArray(data.values)) {
    data.values.forEach(function (item) { state[item.element] = item.value; });
    phase = data.phase;
    remember();
    if (up) post(up, upOrigin, { type: 'save', values: data.values, finish: data.finish === true, commit: data.commit === true, phase: phase });
  }
});

// The page's own unload handlers, however they are set.
var listen = window.addEventListener;
window.addEventListener = function (type, listener) {
  if (type === 'unload' && listener && unloads.indexOf(listener) < 0) unloads.push(listener);
  return listen.apply(window, arguments);
};
try { Object.defineProperty(window, 'onunload', { configurable: true, enumerable: true, get: function () { return onunload; }, set: function (handler) { onunload = handler; } }); } catch (ignored) { /* the browser's own stays */ }
function unload() {
  var event = new Event('unload'), body = document.body, attribute = body && body.getAttribute('onunload');
  var handlers = unloads.concat(onunload || (attribute ? new Function('event', attribute) : []));
  handlers.forEach(function (handler) {
    try { if (typeof handler === 'function') handler.call(window, event); else handler.handleEvent(event); } catch (problem) { setTimeout(function () { throw problem; }, 0); }
  });
}

// The player is about to close: this page, then the pages inside it, do what they do when they are left.
function leave() {
  asked = inner.filter(function (source) { return !source.closed; });
  ['beforeunload', 'pagehide'].forEach(function (type) { window.dispatchEvent(new Event(type, { cancelable: type === 'beforeunload' })); });
  unload();
  send(false, false);
  if (!asked.length) return left();
  asked.forEach(function (source) { post(source, '*', { type: 'leave' }); });
  setTimeout(left, 700);
}
function left() {
  if (!asked) return;
  asked = null;
  post(up, upOrigin, { type: 'left' });
}

function hold(event) {
  if (state || !event.isTrusted) return;
  event.stopImmediatePropagation();
  held.push(event.type);
}
function release() {
  var types = held;
  held = [];
  window.removeEventListener('DOMContentLoaded', hold, true);
  window.removeEventListener('load', hold, true);
  waiting.splice(0).forEach(function (source) { if (state) post(source, '*', Object.assign({ type: 'state' }, snapshot())); });
  types.forEach(function (type) { (type === 'load' ? window : document).dispatchEvent(new Event(type, { bubbles: type !== 'load' })); });
}
if (!state && up) {
  window.addEventListener('DOMContentLoaded', hold, true);
  window.addEventListener('load', hold, true);
  post(up, upOrigin, { type: 'hello' });
  // No answer (the file was opened outside the player): the page goes on without tracking.
  setTimeout(function () { if (!state) release(); }, 3000);
}

function fail(code) { error = code; return 'false'; }
function done() { error = '0'; return 'true'; }
function blank(argument) { return argument === undefined || argument === null || String(argument) === ''; }
function notRunning(call) { return phaseCodes[call][phase === 'ended' ? 1 : 0]; }
function initialize(argument) {
  if (!blank(argument)) return fail('201');
  if (!state) return fail('101');
  if (phase !== 'idle') return fail(phaseCodes.initialize[phase === 'ended' ? 1 : 0]);
  phase = 'running';
  remember();
  return done();
}
function terminate(argument) {
  if (!blank(argument)) return fail('201');
  if (phase !== 'running') return fail(notRunning('terminate'));
  phase = 'ended';
  send(true, true);
  remember();
  return done();
}
function commit(argument) {
  if (!blank(argument)) return fail('201');
  if (phase !== 'running') return fail(notRunning('commit'));
  send(false, true);
  remember();
  return done();
}
function get(element) {
  if (phase !== 'running') { error = notRunning('get'); return ''; }
  var answer = readValue(model, state, String(element));
  error = answer[0];
  return answer[1];
}
function set(element, value) {
  if (phase !== 'running') return fail(notRunning('set'));
  var name = String(element), text = value === undefined || value === null ? '' : String(value);
  var code = checkValue(model, state, name, text, ${RECORDS_MAX_CHARS});
  if (code !== '0') return fail(code);
  state[name] = text;
  dirty[name] = text;
  if (leaving) flush();
  else if (!timer) timer = setTimeout(function () { send(false, false); }, 250);
  return done();
}
function lastError() { return error; }
function errorString(code) { return texts[String(code)] || ''; }
function diagnostic(code) { return blank(code) ? errorString(error) : errorString(code); }

var name = ${JSON.stringify(version === 'scorm_1_2' ? 'API' : 'API_1484_11')};
var api = Object.freeze(${
    version === 'scorm_1_2'
      ? '{ LMSInitialize: initialize, LMSFinish: terminate, LMSGetValue: get, LMSSetValue: set, LMSCommit: commit, LMSGetLastError: lastError, LMSGetErrorString: errorString, LMSGetDiagnostic: diagnostic }'
      : "{ version: '1.0', Initialize: initialize, Terminate: terminate, GetValue: get, SetValue: set, Commit: commit, GetLastError: lastError, GetErrorString: errorString, GetDiagnostic: diagnostic }"
  });
// A page's own "var API = null" must not hide it, and "let API" must stay allowed.
function offer(target, key, value) { Object.defineProperty(target, key, { configurable: true, enumerable: true, get: function () { return value; }, set: function () {} }); }
offer(window, name, api);
if (up) {
  var around = { closed: false, opener: null, length: 0, postMessage: function (message, origin) { up.postMessage(message, origin || '*'); }, focus: function () {}, close: function () {} };
  around[name] = api;
  around.parent = around;
  try { offer(window, framed ? 'parent' : 'opener', around); } catch (ignored) { /* the package finds the API in its own window */ }
}
// Another page may be about to open here, so nothing waits any more. (A download also asks this, and the page stays.)
function flush() { send(false, false); remember(); }
window.addEventListener('beforeunload', function () { leaving = true; flush(); setTimeout(function () { leaving = false; }, 0); });
window.addEventListener('pagehide', function (event) { leaving = true; gone = event.isTrusted === true; flush(); });
window.addEventListener('pageshow', function () { leaving = gone = false; });
})();
`;
  cache.set(version, script);
  return script;
}
