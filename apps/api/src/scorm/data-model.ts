/**
 * AP-SCORM-02 the SCORM 1.2 and SCORM 2004 data models AcademiaPath supports: which elements exist, who may read or
 * write them, their types and sizes, and the error code of every refusal. Everything is decided here.
 *
 * The API checks every value it stores with these rules. The runtime script it serves to a package (runtime-script.ts)
 * must answer LMSSetValue / SetValue at once, so it carries the same tables and these same two functions (their source
 * text): `checkValue` and `readValue` therefore use only their arguments and hold no named inner functions.
 */
export type ScormModelVersion = 'scorm_1_2' | 'scorm_2004';

/** `rw` read and write, `ro` read only, `wo` write only. */
type Access = 'rw' | 'ro' | 'wo';
/** Access, pattern of a valid value, longest value, and the inclusive number range (outside it: the range code). */
export type ElementRule = { access: Access; pattern?: string; max?: number; range?: [number, number] };

export type ScormModel = {
  version: ScormModelVersion;
  /** By element name, with every collection index written as `n`. */
  rules: Record<string, ElementRule>;
  /** Elements of the standard AcademiaPath does not implement, by prefix. */
  unsupported: string[];
  /** The error code of each refusal ('0' means the read simply gives an empty value). */
  codes: Record<'undefined' | 'unsupported' | 'keyword' | 'readOnly' | 'writeOnly' | 'type' | 'range' | 'index' | 'dependency' | 'notSet' | 'full', string>;
};

/** Largest stored interactions and objectives record of one item, in characters of names and values together. */
export const RECORDS_MAX_CHARS = 200_000;

// ---- Value types ----

const SPAN_12 = '^\\d{2,4}:\\d{2}:\\d{2}(\\.\\d{1,2})?$';
const DECIMAL_12 = '^-?\\d{1,10}(\\.\\d{1,10})?$';
const SPAN_2004 = '^P(?=\\d|T\\d)(\\d{1,6}Y)?(\\d{1,6}M)?(\\d{1,6}D)?(T(?=\\d)(\\d{1,8}H)?(\\d{1,8}M)?(\\d{1,8}(\\.\\d{1,2})?S)?)?$';
const REAL_2004 = '^-?\\d{1,20}(\\.\\d{1,20})?$';
const TIME_2004 = '^(19[7-9]\\d|20[0-3]\\d)(-\\d{2}(-\\d{2}(T\\d{2}(:\\d{2}(:\\d{2}(\\.\\d{1,2})?)?)?(Z|[+-]\\d{2}(:?\\d{2})?)?)?)?)?$';

const blankOr = (pattern: string) => `${pattern}|^$`;
const oneOf = (...words: string[]) => `^(${words.join('|')})$`;

const score12 = { access: 'rw', pattern: blankOr(DECIMAL_12), range: [0, 100] } as const satisfies ElementRule;
const real = { access: 'rw', pattern: REAL_2004 } as const satisfies ElementRule;
const scaled = { access: 'rw', pattern: REAL_2004, range: [-1, 1] } as const satisfies ElementRule;
const measure = { access: 'rw', pattern: REAL_2004, range: [0, 1] } as const satisfies ElementRule;
const ro: ElementRule = { access: 'ro' };
const text = (max: number, access: Access = 'rw'): ElementRule => ({ access, max });
const identifier = (max: number, access: Access = 'rw'): ElementRule => ({ access, max, pattern: '\\S' });

const SCORM_12: ScormModel = {
  version: 'scorm_1_2',
  codes: { undefined: '201', unsupported: '401', keyword: '402', readOnly: '403', writeOnly: '404', type: '405', range: '405', index: '201', dependency: '201', notSet: '0', full: '101' },
  unsupported: ['cmi.comments', 'cmi.student_preference'],
  rules: {
    'cmi.core.student_id': ro,
    'cmi.core.student_name': ro,
    'cmi.core.lesson_location': text(255),
    'cmi.core.credit': ro,
    'cmi.core.lesson_status': { access: 'rw', pattern: oneOf('passed', 'completed', 'failed', 'incomplete', 'browsed') },
    'cmi.core.entry': ro,
    'cmi.core.score.raw': score12,
    'cmi.core.score.min': score12,
    'cmi.core.score.max': score12,
    'cmi.core.total_time': ro,
    'cmi.core.lesson_mode': ro,
    'cmi.core.exit': { access: 'wo', pattern: '^(time-out|suspend|logout|)$' },
    'cmi.core.session_time': { access: 'wo', pattern: SPAN_12 },
    'cmi.suspend_data': text(4096),
    'cmi.launch_data': ro,
    'cmi.student_data.mastery_score': ro,
    'cmi.objectives.n.id': identifier(255),
    'cmi.objectives.n.score.raw': score12,
    'cmi.objectives.n.score.min': score12,
    'cmi.objectives.n.score.max': score12,
    'cmi.objectives.n.status': { access: 'rw', pattern: oneOf('passed', 'completed', 'failed', 'incomplete', 'browsed', 'not attempted') },
    'cmi.interactions.n.id': identifier(255, 'wo'),
    'cmi.interactions.n.objectives.n.id': identifier(255, 'wo'),
    'cmi.interactions.n.time': { access: 'wo', pattern: '^([01]\\d|2[0-3]):[0-5]\\d:[0-5]\\d(\\.\\d{1,2})?$' },
    'cmi.interactions.n.type': { access: 'wo', pattern: oneOf('true-false', 'choice', 'fill-in', 'matching', 'performance', 'sequencing', 'likert', 'numeric') },
    'cmi.interactions.n.correct_responses.n.pattern': text(4096, 'wo'),
    'cmi.interactions.n.weighting': { access: 'wo', pattern: DECIMAL_12 },
    'cmi.interactions.n.student_response': text(4096, 'wo'),
    'cmi.interactions.n.result': { access: 'wo', pattern: `^(correct|wrong|unanticipated|neutral)$|${DECIMAL_12}` },
    'cmi.interactions.n.latency': { access: 'wo', pattern: SPAN_12 },
  },
};

const SCORM_2004: ScormModel = {
  version: 'scorm_2004',
  codes: { undefined: '401', unsupported: '402', keyword: '404', readOnly: '404', writeOnly: '405', type: '406', range: '407', index: '351', dependency: '408', notSet: '403', full: '351' },
  unsupported: ['cmi.comments_from_learner', 'cmi.comments_from_lms', 'cmi.learner_preference', 'adl.nav', 'adl.data'],
  rules: {
    'cmi.learner_id': ro,
    'cmi.learner_name': ro,
    'cmi.location': text(1000),
    'cmi.credit': ro,
    'cmi.mode': ro,
    'cmi.entry': ro,
    'cmi.exit': { access: 'wo', pattern: '^(time-out|suspend|logout|normal|)$' },
    'cmi.completion_status': { access: 'rw', pattern: oneOf('completed', 'incomplete', 'not attempted', 'unknown') },
    'cmi.completion_threshold': ro,
    'cmi.success_status': { access: 'rw', pattern: oneOf('passed', 'failed', 'unknown') },
    'cmi.scaled_passing_score': ro,
    'cmi.progress_measure': measure,
    'cmi.score.scaled': scaled,
    'cmi.score.raw': real,
    'cmi.score.min': real,
    'cmi.score.max': real,
    'cmi.session_time': { access: 'wo', pattern: SPAN_2004 },
    'cmi.total_time': ro,
    'cmi.suspend_data': text(64_000),
    'cmi.launch_data': ro,
    'cmi.max_time_allowed': ro,
    'cmi.time_limit_action': ro,
    'cmi.objectives.n.id': identifier(4000),
    'cmi.objectives.n.score.scaled': scaled,
    'cmi.objectives.n.score.raw': real,
    'cmi.objectives.n.score.min': real,
    'cmi.objectives.n.score.max': real,
    'cmi.objectives.n.success_status': { access: 'rw', pattern: oneOf('passed', 'failed', 'unknown') },
    'cmi.objectives.n.completion_status': { access: 'rw', pattern: oneOf('completed', 'incomplete', 'not attempted', 'unknown') },
    'cmi.objectives.n.progress_measure': measure,
    'cmi.objectives.n.description': text(1000),
    'cmi.interactions.n.id': identifier(4000),
    'cmi.interactions.n.type': { access: 'rw', pattern: oneOf('true-false', 'choice', 'fill-in', 'long-fill-in', 'matching', 'performance', 'sequencing', 'likert', 'numeric', 'other') },
    'cmi.interactions.n.objectives.n.id': identifier(4000),
    'cmi.interactions.n.timestamp': { access: 'rw', pattern: TIME_2004 },
    'cmi.interactions.n.correct_responses.n.pattern': text(8000),
    'cmi.interactions.n.weighting': real,
    'cmi.interactions.n.learner_response': text(8000),
    'cmi.interactions.n.result': { access: 'rw', pattern: `^(correct|incorrect|unanticipated|neutral)$|${REAL_2004}` },
    'cmi.interactions.n.latency': { access: 'rw', pattern: SPAN_2004 },
    'cmi.interactions.n.description': text(1000),
  },
};

export const SCORM_MODELS: Record<ScormModelVersion, ScormModel> = { scorm_1_2: SCORM_12, scorm_2004: SCORM_2004 };

/** Interactions and objectives: kept in a size-capped record and not reported. */
export const isRecordElement = (element: string) => element.startsWith('cmi.interactions.') || element.startsWith('cmi.objectives.');

export type ScormState = Record<string, string>;

/**
 * Whether a package may set `element` to `value` given what is stored: '0', or the standard's error code.
 * (Self-contained: also runs inside the package's window, see above.)
 */
export function checkValue(model: ScormModel, state: ScormState, element: string, value: string, recordsMax: number): string {
  const codes = model.codes;
  const last = element.slice(element.lastIndexOf('.') + 1);
  const name = element.replace(/\.\d+(?=\.|$)/g, '.n');
  const rule = Object.prototype.hasOwnProperty.call(model.rules, name) ? model.rules[name] : undefined;
  if (!rule) {
    if (last === '_children' || last === '_count' || last === '_version') return codes.keyword;
    for (const prefix of model.unsupported) if (element.indexOf(prefix) === 0) return codes.unsupported;
    return codes.undefined;
  }
  if (rule.access === 'ro') return codes.readOnly;
  // A collection grows by one: an index may be an existing record or the next one.
  const parts = element.split('.');
  for (let at = 1; at < parts.length; at += 1) {
    if (!/^\d+$/.test(parts[at]!)) continue;
    if (parts[at] !== String(Number(parts[at]))) return codes.index;
    const prefix = parts.slice(0, at).join('.') + '.';
    let count = 0;
    for (const key in state) {
      if (key.indexOf(prefix) !== 0) continue;
      const index = parseInt(key.slice(prefix.length), 10);
      if (index >= count) count = index + 1;
    }
    if (Number(parts[at]) > count) return codes.index;
  }
  if (rule.max !== undefined && value.length > rule.max) return codes.type;
  if (rule.pattern !== undefined && !new RegExp(rule.pattern).test(value)) return codes.type;
  if (rule.range && value !== '' && (Number(value) < rule.range[0] || Number(value) > rule.range[1])) return codes.range;
  if (parts[1] === 'interactions' || parts[1] === 'objectives') {
    // SCORM 2004: a record's identifier is set before anything else in it.
    const id = parts.slice(0, 3).join('.') + '.id';
    if (model.version === 'scorm_2004' && element !== id && state[id] === undefined) return codes.dependency;
    let size = element.length + value.length;
    for (const key in state) {
      if (key !== element && (key.indexOf('cmi.interactions.') === 0 || key.indexOf('cmi.objectives.') === 0)) size += key.length + state[key]!.length;
    }
    if (size > recordsMax) return codes.full;
  }
  return '0';
}

/**
 * What a package reads for `element`: the error code ('0' when it is readable) and the value.
 * (Self-contained: also runs inside the package's window, see above.)
 */
export function readValue(model: ScormModel, state: ScormState, element: string): [code: string, value: string] {
  const codes = model.codes;
  const name = element.replace(/\.\d+(?=\.|$)/g, '.n');
  if (element === 'cmi._version') return ['0', model.version === 'scorm_2004' ? '1.0' : '3.4'];
  const dot = element.lastIndexOf('.');
  const parent = element.slice(0, dot);
  const last = element.slice(dot + 1);
  if (last === '_children' || last === '_count') {
    const children: string[] = [];
    const base = parent.replace(/\.\d+(?=\.|$)/g, '.n') + '.';
    for (const key in model.rules) {
      if (key.indexOf(base) !== 0) continue;
      const rest = key.slice(base.length);
      // The children of a collection are those of its records.
      const child = (rest.indexOf('n.') === 0 ? rest.slice(2) : rest).split('.')[0]!;
      if (children.indexOf(child) < 0) children.push(child);
    }
    const collection = Object.keys(model.rules).some((key) => key.indexOf(base + 'n.') === 0);
    if (!children.length || (last === '_count' && !collection)) return [model.version === 'scorm_2004' ? '301' : last === '_count' ? '203' : '202', ''];
    if (last === '_children') return ['0', children.join(',')];
    let count = 0;
    for (const key in state) {
      if (key.indexOf(parent + '.') !== 0) continue;
      const index = parseInt(key.slice(parent.length + 1), 10);
      if (index >= count) count = index + 1;
    }
    return ['0', String(count)];
  }
  const rule = Object.prototype.hasOwnProperty.call(model.rules, name) ? model.rules[name] : undefined;
  if (!rule) {
    for (const prefix of model.unsupported) if (element.indexOf(prefix) === 0) return [codes.unsupported, ''];
    return [codes.undefined, ''];
  }
  if (rule.access === 'wo') return [codes.writeOnly, ''];
  const value = Object.prototype.hasOwnProperty.call(state, element) ? state[element] : undefined;
  return value === undefined ? [codes.notSet, ''] : ['0', value];
}
