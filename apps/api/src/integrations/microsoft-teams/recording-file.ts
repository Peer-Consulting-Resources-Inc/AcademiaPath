/**
 * AP-MEET-08: which video file in the host account's OneDrive is a given Teams recording. Pure rules on what Graph says
 * about both; Graph itself does not link them. The times decide: the file was created around the recording's start or
 * after its end, and is as long as it. The start time in the file name, whose time zone varies, and then the class title
 * decide between files the times leave open; a name whose time belongs to another recording rules a file out. A file is
 * never guessed: when more than one is left, or none, the recording is not opened (another class could be shown instead).
 */
import { offsetMs } from '../../calendar/time.js';
import type { DriveFile, TeamsRecording } from './graph.js';

export type FileMatch = { file: DriveFile } | { file: null; reason: 'no_match' | 'ambiguous'; inTime: number };

const MINUTE = 60_000;
/**
 * Microsoft does not document when the file is created: files seen so far are made as the recording starts, others may
 * only appear once it has ended and was processed. Both count, each with its margin.
 */
const BEFORE_MS = 10 * MINUTE;
const AFTER_START_MS = 10 * MINUTE;
const AFTER_END_MS = 60 * MINUTE;
/** Two times that say the same. */
const SAME_MS = 2 * MINUTE;
/** Every time zone is a multiple of this away from UTC. */
const ZONE_STEP_MS = 15 * MINUTE;

const normalized = (value: string) =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');

/**
 * What the time in the file name ("Title-20261201_083000-Meeting Recording.mp4": the recording's start, in a time zone
 * that varies) says about a recording. `same`: its start, read in UTC or in the class's time zone. `other`: no time zone
 * makes it that start, or read in one of those two it lies between that start and when the file was made, so that a later
 * recording explains the file. Null: no time in the name, or it does not tell.
 */
function namedStart(file: DriveFile, recording: TeamsRecording, timeZone: string): 'same' | 'other' | null {
  const match = /(?<!\d)(20\d{2})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})?(?!\d)/.exec(file.name);
  if (!match) return null;
  const [year, month, day, hour, minute, second = 0] = match.slice(1).map((value) => (value === undefined ? undefined : Number(value))) as [number, number, number, number, number, number?];
  const named = Date.UTC(year, month - 1, day, hour, minute, second);
  const start = recording.createdAt.getTime();
  const read = [0, offsetMs(start, timeZone)].map((offset) => named - offset);
  if (read.some((time) => Math.abs(time - start) <= SAME_MS)) return 'same';
  const zone = named - start;
  if (Math.abs(zone - Math.round(zone / ZONE_STEP_MS) * ZONE_STEP_MS) > SAME_MS || Math.abs(zone) > 14 * 60 * MINUTE + SAME_MS) return 'other';
  return read.some((time) => time > start && time <= file.createdAt.getTime() + SAME_MS) ? 'other' : null;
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

/** Made around the recording's start, or from its end on. */
function madeInTime(file: DriveFile, recording: TeamsRecording): boolean {
  const made = file.createdAt.getTime();
  const start = recording.createdAt.getTime();
  const { end } = lengthOf(recording);
  return (made >= start - BEFORE_MS && made <= start + AFTER_START_MS) || (made >= end - BEFORE_MS && made <= end + AFTER_END_MS);
}

/** Whose file it can be by when it was made: the recording that had just started, and the last one that had ended. */
function makers(file: DriveFile, recordings: readonly TeamsRecording[]): TeamsRecording[] {
  const made = file.createdAt.getTime() + MINUTE;
  const last = (time: (recording: TeamsRecording) => number, margin: number) =>
    recordings.filter((recording) => time(recording) <= made && made - time(recording) <= margin + MINUTE).sort((a, b) => time(b) - time(a))[0];
  return [last((recording) => recording.createdAt.getTime(), AFTER_START_MS), last((recording) => lengthOf(recording).end, AFTER_END_MS)].filter((recording) => recording !== undefined);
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
  const candidates = files
    .filter((file) => file.video && madeInTime(file, recording))
    .map((file) => ({
      file,
      named: namedStart(file, recording, session.timeZone),
      length: compareLength(file, recording),
      titled: prefix !== '' && normalized(file.name).startsWith(prefix),
    }))
    // Another recording: its name or its length says so.
    .filter((entry) => entry.named !== 'other' && entry.length !== 'other')
    // Any video could be in the drive: there, being made at the right time is not enough.
    .filter((entry) => !anywhere || entry.named === 'same' || entry.length === 'same' || entry.titled)
    .map((entry) => {
      if (entry.named === 'same') return { ...entry, claim: 'ours' as const };
      const possible = makers(entry.file, [recording, ...siblings]).filter((maker) => maker === recording || (namedStart(entry.file, maker, session.timeZone) !== 'other' && compareLength(entry.file, maker) !== 'other'));
      if (!possible.some((maker) => maker !== recording)) return { ...entry, claim: 'ours' as const };
      return { ...entry, claim: possible.includes(recording) ? ('unclear' as const) : ('theirs' as const) };
    })
    .filter((entry) => entry.claim !== 'theirs');
  let left = candidates.filter((entry) => entry.claim === 'ours');
  for (const agrees of [
    (entry: (typeof left)[number]) => entry.named === 'same',
    (entry: (typeof left)[number]) => entry.length === 'same',
    (entry: (typeof left)[number]) => entry.titled,
  ]) {
    const kept = left.filter(agrees);
    if (kept.length) left = kept;
  }
  if (left.length === 1) return { file: left[0]!.file };
  return { file: null, reason: candidates.length ? 'ambiguous' : 'no_match', inTime: candidates.length };
}
