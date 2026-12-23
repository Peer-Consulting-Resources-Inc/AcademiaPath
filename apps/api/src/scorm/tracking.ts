/**
 * AP-SCORM-02 what a package's data means for AcademiaPath: applying the values it sets, resuming, time, and the
 * status and score of one item (SCO). Pure functions; the database side is attempts.ts.
 */
import { checkValue, isRecordElement, RECORDS_MAX_CHARS, SCORM_MODELS, type ScormModelVersion, type ScormState } from './data-model.js';

export type ScormValue = { element: string; value: string };
export type ScormRejection = { element: string; errorCode: string };

/** `in_progress` until the package reports an end; `passed` and `failed` only when it says so (or a mastery score does). */
export const ITEM_STATUSES = ['in_progress', 'completed', 'passed', 'failed'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];
export const isFinished = (status: ItemStatus) => status !== 'in_progress';

/** Scores are kept in basis points: 10 000 is the full score. */
export const FULL_SCORE = 10_000;

const names = {
  scorm_1_2: { session: 'cmi.core.session_time', exit: 'cmi.core.exit', score: 'cmi.core.score' },
  scorm_2004: { session: 'cmi.session_time', exit: 'cmi.exit', score: 'cmi.score' },
} as const;

/**
 * Applies the values in order. A refused value changes nothing and is returned with its SCORM error code; the others
 * are kept. `data` and `records` are new objects.
 */
export function applyValues(version: ScormModelVersion, stored: { data: ScormState; records: ScormState }, values: readonly ScormValue[]) {
  const model = SCORM_MODELS[version];
  const data = { ...stored.data };
  const records = { ...stored.records };
  const rejected: ScormRejection[] = [];
  for (const { element, value } of values) {
    const target = isRecordElement(element) ? records : data;
    const errorCode = checkValue(model, target, element, value, RECORDS_MAX_CHARS);
    if (errorCode === '0') target[element] = value;
    else rejected.push({ element, errorCode });
  }
  return { data, records, rejected };
}

const number = (value: string | undefined): number | null => (value === undefined || value.trim() === '' || !Number.isFinite(Number(value)) ? null : Number(value));

/**
 * The reported score in basis points of the full score: the scaled score (2004), else raw / max; without a maximum, raw
 * is a percentage. Negative scores count as 0 and scores above the maximum as the maximum. Null without a score.
 */
export function scoreOf(version: ScormModelVersion, data: ScormState): number | null {
  const base = names[version].score;
  const scaled = version === 'scorm_2004' ? number(data[`${base}.scaled`]) : null;
  const raw = number(data[`${base}.raw`]);
  const max = number(data[`${base}.max`]);
  if (scaled === null && (raw === null || (max !== null && max <= 0))) return null;
  const fraction = scaled ?? raw! / (max ?? 100);
  return Math.round(Math.min(1, Math.max(0, fraction)) * FULL_SCORE);
}

/**
 * An item's status from what the package reported. When the package ends its session without ever reporting one, the
 * standard has the LMS decide: completed, or (SCORM 1.2 with a mastery score and a raw score) passed or failed.
 */
export function statusOf(version: ScormModelVersion, data: ScormState, options: { ended: boolean; masteryScore?: number | null }): ItemStatus {
  if (version === 'scorm_1_2') {
    const reported = data['cmi.core.lesson_status'];
    const raw = number(data['cmi.core.score.raw']);
    const mastery = options.masteryScore ?? null;
    if (options.ended && mastery !== null && raw !== null && reported !== 'incomplete' && reported !== 'browsed') return raw >= mastery ? 'passed' : 'failed';
    if (reported === 'passed' || reported === 'failed' || reported === 'completed') return reported;
    if (reported === 'browsed') return 'completed';
    return options.ended && reported === undefined ? 'completed' : 'in_progress';
  }
  const completion = data['cmi.completion_status'] ?? 'unknown';
  const success = data['cmi.success_status'] ?? 'unknown';
  if (completion === 'incomplete' || completion === 'not attempted') return 'in_progress';
  if (success === 'passed' || success === 'failed') return success;
  if (completion === 'completed') return 'completed';
  return options.ended ? 'completed' : 'in_progress';
}

// ---- Time (hundredths of a second) ----

const DAY = 24 * 60 * 60 * 100;
/** More than any real session or item needs (200 days): a larger value is cut to it. */
export const MAX_CENTISECONDS = 200 * DAY;
export const addTime = (a: number, b: number) => Math.min(MAX_CENTISECONDS, a + b);

export function parseTime(version: ScormModelVersion, value: string | undefined): number | null {
  if (!value) return null;
  let total: number;
  if (version === 'scorm_1_2') {
    const [hours, minutes, seconds] = value.split(':').map(Number);
    total = (hours! * 3600 + minutes! * 60 + seconds!) * 100;
  } else {
    const match = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(value);
    if (!match) return null;
    const [years, months, days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
    total = (years! * 365 + months! * 30 + days!) * DAY + (hours! * 3600 + minutes! * 60 + seconds!) * 100;
  }
  return Number.isFinite(total) ? Math.min(MAX_CENTISECONDS, Math.round(total)) : null;
}

export function formatTime(version: ScormModelVersion, centiseconds: number): string {
  const hours = Math.floor(centiseconds / 360_000);
  const minutes = Math.floor((centiseconds % 360_000) / 6000);
  const seconds = (centiseconds % 6000) / 100;
  if (version === 'scorm_2004') return `PT${hours}H${minutes}M${seconds}S`;
  const two = (value: number) => String(value).padStart(2, '0');
  return `${String(hours).padStart(4, '0')}:${two(minutes)}:${seconds.toFixed(2).padStart(5, '0')}`;
}

/** The session's time and exit, which belong to the session and not to the stored data. */
export function takeSession(version: ScormModelVersion, data: ScormState) {
  const { session, exit } = names[version];
  const rest = { ...data };
  delete rest[session];
  delete rest[exit];
  return { data: rest, sessionCentiseconds: parseTime(version, data[session]), exit: data[exit] };
}

export type LaunchFacts = {
  /** An opaque id of this attempt: a package never receives the student's name, email or account id. */
  learnerId: string;
  mode: 'normal' | 'review' | 'browse';
  /** True when an earlier session of this attempt left data to resume from. */
  resumed: boolean;
  totalCentiseconds: number;
  launchData: string | null;
  masteryScore: number | null;
  data: ScormState;
  records: ScormState;
};

/** Every value a package can read when it starts. */
export function initialElements(version: ScormModelVersion, facts: LaunchFacts): ScormState {
  const credit = facts.mode === 'normal' ? 'credit' : 'no-credit';
  const entry = facts.mode === 'normal' ? (facts.resumed ? 'resume' : 'ab-initio') : '';
  const total = formatTime(version, facts.totalCentiseconds);
  const own: ScormState =
    version === 'scorm_1_2'
      ? {
          'cmi.core.lesson_location': '',
          'cmi.core.lesson_status': 'not attempted',
          'cmi.core.score.raw': '',
          'cmi.core.score.min': '',
          'cmi.core.score.max': '',
          'cmi.suspend_data': '',
          'cmi.launch_data': facts.launchData ?? '',
          'cmi.student_data.mastery_score': facts.masteryScore === null ? '' : String(facts.masteryScore),
          ...facts.data,
          'cmi.core.student_id': facts.learnerId,
          'cmi.core.student_name': '',
          'cmi.core.credit': credit,
          'cmi.core.lesson_mode': facts.mode,
          'cmi.core.entry': entry,
          'cmi.core.total_time': total,
        }
      : {
          'cmi.completion_status': 'unknown',
          'cmi.success_status': 'unknown',
          'cmi.time_limit_action': 'continue,no message',
          ...(facts.launchData === null ? {} : { 'cmi.launch_data': facts.launchData }),
          ...facts.data,
          'cmi.learner_id': facts.learnerId,
          'cmi.learner_name': '',
          'cmi.credit': credit,
          'cmi.mode': facts.mode,
          'cmi.entry': entry,
          'cmi.total_time': total,
        };
  return { ...own, ...facts.records };
}
