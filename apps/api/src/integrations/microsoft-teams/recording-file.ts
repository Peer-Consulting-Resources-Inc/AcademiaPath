/**
 * AP-MEET-08: which video file in the host account's OneDrive is a given Teams recording. Pure rules on what Graph says
 * about both; Graph itself does not link them. The times decide: when the file was created, the start time Teams writes
 * into the file name, and the length of the video. The class title only decides between files the times leave open. A
 * file is never guessed: when more than one is left, or none, the recording is not opened (another class could be shown
 * instead).
 */
import { offsetMs } from '../../calendar/time.js';
import type { DriveFile, TeamsRecording } from './graph.js';

export type FileMatch = { file: DriveFile } | { file: null; reason: 'no_match' | 'ambiguous'; inTime: number };

const MINUTE = 60_000;
/** Teams creates the file while or soon after it records. */
const BEFORE_START_MS = 10 * MINUTE;
const AFTER_END_MS = 60 * MINUTE;
/** A long recording can take hours to appear; such a late file needs its own start time to be recognised. */
const LATE_MS = 24 * 60 * MINUTE;
const START_TOLERANCE_MS = 2 * MINUTE;

const normalized = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');

/**
 * Whether the time in the file name ("Title-20261201_133000-Meeting Recording.mp4") is the recording's start, in UTC or
 * in the class's time zone (Microsoft does not document which one Teams writes); null without a time in the name.
 */
function startAgrees(name: string, start: number, timeZone: string): boolean | null {
  const match = /(?<!\d)(20\d{2})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})?(?!\d)/.exec(name);
  if (!match) return null;
  const [year, month, day, hour, minute, second = 0] = match.slice(1).map((value) => (value === undefined ? undefined : Number(value))) as [number, number, number, number, number, number?];
  const named = Date.UTC(year, month - 1, day, hour, minute, second);
  return [0, offsetMs(start, timeZone)].some((offset) => Math.abs(named - offset - start) <= START_TOLERANCE_MS);
}

function lengthOf(recording: TeamsRecording): { end: number; length: number | null } {
  const start = recording.createdAt.getTime();
  const end = recording.endAt?.getTime() ?? start;
  return { end, length: end > start ? end - start : null };
}

/** The video's length against the recording's: null when either is unknown, or they are neither close nor far apart. */
function compareLength(file: DriveFile, recording: TeamsRecording): 'same' | 'other' | null {
  const { length } = lengthOf(recording);
  if (length === null || file.durationMs === null) return null;
  const off = Math.abs(file.durationMs - length);
  if (off <= Math.min(2 * MINUTE, Math.max(MINUTE / 2, length / 10))) return 'same';
  return off > Math.max(3 * MINUTE, length / 10) ? 'other' : null;
}

/**
 * `siblings`: the meeting's other recordings, which their files belong to. `anywhere`: the files were searched for in the
 * whole drive, not listed from its recordings folder.
 */
export function matchRecordingFile(
  files: readonly DriveFile[],
  recording: TeamsRecording,
  session: { title: string; timeZone: string },
  { siblings = [], anywhere = false }: { siblings?: readonly TeamsRecording[]; anywhere?: boolean } = {},
): FileMatch {
  const prefix = normalized(session.title).slice(0, 24);
  const start = recording.createdAt.getTime();
  const { end } = lengthOf(recording);
  const candidates = files
    .filter((file) => file.video && file.createdAt.getTime() >= start - BEFORE_START_MS && file.createdAt.getTime() <= end + LATE_MS)
    .map((file) => ({
      file,
      sameStart: startAgrees(file.name, start, session.timeZone),
      length: compareLength(file, recording),
      late: file.createdAt.getTime() > end + AFTER_END_MS,
      titled: prefix !== '' && normalized(file.name).startsWith(prefix),
    }))
    // Another recording: its name or its length says so.
    .filter((entry) => entry.sameStart !== false && entry.length !== 'other')
    .filter((entry) => {
      if (entry.sameStart) return true;
      // Any video could be in the drive: there, being created at the right time is not enough.
      if (entry.late || (anywhere && entry.length !== 'same' && !entry.titled)) return false;
      // Made nearer to the end of the meeting's other recording: that one's file, unless its length says otherwise.
      const from = (other: TeamsRecording) => Math.abs(entry.file.createdAt.getTime() - lengthOf(other).end);
      return !siblings.some((other) => from(other) < from(recording) && compareLength(entry.file, other) !== 'other');
    });
  let left = candidates;
  for (const agrees of [
    (entry: (typeof left)[number]) => entry.sameStart === true,
    (entry: (typeof left)[number]) => entry.length === 'same',
    (entry: (typeof left)[number]) => entry.titled,
  ]) {
    const kept = left.filter(agrees);
    if (kept.length) left = kept;
  }
  if (left.length === 1) return { file: left[0]!.file };
  return { file: null, reason: left.length ? 'ambiguous' : 'no_match', inTime: candidates.length };
}
