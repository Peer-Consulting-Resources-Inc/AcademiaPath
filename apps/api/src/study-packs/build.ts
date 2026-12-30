/**
 * AP-STUDY-01: builds a study pack in a worker thread with a hard time and memory limit (at most two at once). Never
 * throws: every failure is an outcome with a code, stored as a failed revision, so a build never breaks an upload.
 */
import type { courseDocuments } from '../db/schema/index.js';
import type { ReadDocument } from '../documents/reading.js';
import { createSlots, runIsolated, siblingWorker, SlotWaitAborted } from '../workers/isolated.js';
import { FAILURE_MESSAGES, rulesV1Generator, type StudyPackFailureCode } from './generator.js';
import type { CourseTerm, StudyPack, StudyPackInput } from './types.js';

const WORKER_URL = siblingWorker('build-worker', import.meta.url);
const withSlot = createSlots(2);
const HEAP_MB = 256;
/** A build is not started with less time than this left. */
export const MIN_BUILD_MS = 1000;

export type BuildFailureCode =
  | StudyPackFailureCode
  | 'timeout'
  | 'error'
  /** AP-REBUILD-01B: the PDF was read, but too poorly to study from (the quality report says why). */
  | 'not_usable'
  /** AP-REBUILD-01B: the PDF reader gave up on the file. */
  | 'reading_failed';
export type BuildOutcome =
  | { ok: true; pack: StudyPack; bytes: number; buildMs: number; generator: string; generatorVersion: string }
  | { ok: false; code: BuildFailureCode; message: string; buildMs: number | null; generator: string; generatorVersion: string };

type WorkerReply = { ok: true; json: string; bytes: number; buildMs: number } | { ok: false; code: StudyPackFailureCode | 'error'; message: string };

const generator = { generator: rulesV1Generator.id, generatorVersion: rulesV1Generator.version };
const timeoutMessage = (ms: number) => `Building the study pack took longer than ${Math.max(1, Math.round(ms / 1000))} seconds.`;
const READING_MESSAGES = {
  not_usable: 'The PDF could not be read well enough to build study content from it.',
  reading_failed: 'Reading the PDF did not finish.',
} as const;
const failed = (code: BuildFailureCode, message: string): BuildOutcome => ({ ok: false, code, message, buildMs: null, ...generator });

type BuildDocument = Pick<typeof courseDocuments.$inferSelect, 'fileName' | 'format' | 'segments' | 'structure' | 'sha256'>;
/** What a pack is built from besides the document: pages staff put back, and the course's other key terms (AP-REBUILD-01 C1). */
export type BuildWith = { restoredPages: number[]; courseTerms: CourseTerm[] };

/**
 * The builder's input from a stored document, seeded by its SHA-256: what the PDF reader read (AP-REBUILD-01B), otherwise
 * the text and layout hints extracted at upload.
 */
export function studyPackInput(document: BuildDocument, { restoredPages, courseTerms }: BuildWith, read: Pick<ReadDocument, 'content' | 'segments'> | null = null): StudyPackInput {
  return {
    title: document.fileName.replace(/\.[a-z0-9]{2,5}$/i, ''),
    segments: read?.segments ?? document.segments,
    format: document.format,
    structure: document.structure ?? null,
    restoredPages,
    seed: document.sha256,
    courseTerms,
    ...(read ? { extracted: read.content } : {}),
  };
}

/** AP-REBUILD-01B: why nothing is built from a PDF at all. */
export const readingFailure = (code: keyof typeof READING_MESSAGES): BuildOutcome => failed(code, READING_MESSAGES[code]);

/** Builds from a document as it was read; a PDF that is not usable gives a failure with that reason. */
export function buildFrom(build: typeof buildInWorker, document: BuildDocument, read: ReadDocument | null, withThese: BuildWith, timeoutMs: number, signal?: AbortSignal): Promise<BuildOutcome> {
  if (read?.quality.verdict === 'not_usable') return Promise.resolve(readingFailure('not_usable'));
  return build(studyPackInput(document, withThese, read), timeoutMs, signal);
}

export async function buildInWorker(input: StudyPackInput, timeoutMs: number, signal?: AbortSignal): Promise<BuildOutcome> {
  if (!input.segments.length) return failed('no_text', FAILURE_MESSAGES.no_text);
  if (timeoutMs < MIN_BUILD_MS) return failed('timeout', timeoutMessage(timeoutMs));
  const deadline = Date.now() + timeoutMs;
  const waitSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  try {
    const result = await withSlot(
      () => runIsolated<WorkerReply>(WORKER_URL, { input }, [], { timeoutMs: Math.max(1, deadline - Date.now()), heapMb: HEAP_MB }, signal),
      waitSignal,
    );
    if (!result.ok) return failed(result.reason === 'memory' ? 'too_large' : result.reason === 'crash' ? 'error' : 'timeout', result.reason === 'memory' ? FAILURE_MESSAGES.too_large : result.reason === 'crash' ? 'The study pack could not be built.' : timeoutMessage(timeoutMs));
    const reply = result.value;
    if (!reply.ok) return failed(reply.code, reply.message);
    return { ok: true, pack: JSON.parse(reply.json) as StudyPack, bytes: reply.bytes, buildMs: reply.buildMs, ...generator };
  } catch (error) {
    if (error instanceof SlotWaitAborted) return failed('timeout', timeoutMessage(timeoutMs));
    return failed('error', 'The study pack could not be built.');
  }
}
