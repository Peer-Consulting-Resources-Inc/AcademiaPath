/**
 * AP-REBUILD-01B: runs the PDF reader (apps/api/pdf-reader/read_pdf.py: pdfplumber, pypdfium2 and Tesseract) as a separate
 * process, one at a time per instance. The process gets an empty environment, the file on standard input and nothing
 * else; it limits its own memory, network and file access, and it is killed with everything it started when it runs over
 * its time. Pages arrive one line at a time, so the pages that were read are kept whatever happens next.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSlots, SlotWaitAborted } from '../workers/isolated.js';

const SCRIPT = fileURLToPath(new URL('../../pdf-reader/read_pdf.py', import.meta.url));
/** Where `apps/api/pdf-reader/install.sh` puts the reader's libraries in a development checkout. */
export const defaultReaderDirectory = fileURLToPath(new URL('../../pdf-reader/.installed', import.meta.url));
const OUTPUT_VERSION = 1;
/** A run with less time than this may stop before the slowest page is done (14 s, and about 2 s to start). */
const FULL_RUN_MS = 16_000;
/** A page of text is a few KB of JSON; more than this in one run is not a document. */
const MAX_OUTPUT_BYTES = 48 * 1024 * 1024;

/** The Python versions the pinned libraries exist for. */
export function defaultReaderPython(path = process.env.PATH ?? ''): string {
  for (const name of ['python3.11', 'python3.12', 'python3.13']) {
    for (const directory of path.split(delimiter)) if (directory && existsSync(join(directory, name))) return join(directory, name);
  }
  return 'python3';
}

export type PdfReaderConfig = {
  /** The folder with the reader's libraries, Tesseract and language data. */
  directory: string;
  python: string;
  /** Memory limit of the reader's process, and of Tesseract, each. */
  memoryMb: number;
  /** A run starts no further page after this long. */
  stepMs: number;
  /** A run is killed after this long (a single page may take up to about 14 s). */
  killMs: number;
};

export type RawBlock = {
  type: 'paragraph' | 'list_item' | 'table' | 'caption' | 'example' | 'callout';
  text: string;
  size: number;
  bold: boolean;
  /** Position on the page, 0 (top) to 1 (bottom). */
  top: number;
  bottom: number;
  ordered?: boolean;
  number?: number | null;
  /** Tables: rows of cells, and whether only the first one is set in bold. */
  rows?: string[][];
  header?: boolean;
  /** Text in a frame or on a coloured box, together with other text. */
  framed?: boolean;
  /** Read by OCR, and maybe not a line of text at all: a word that is only guessed, strokes, or words far apart. */
  doubtful?: boolean;
};
/** `ok`; `blank`; `picture` (no text in it, or only names and labels); or not read: the OCR was too unsure, it took too long, or it failed. */
export type PageStatus = 'ok' | 'blank' | 'picture' | 'low_confidence' | 'timeout' | 'error';
export type RawPage = {
  page: number;
  source: 'text' | 'ocr' | 'none';
  status: PageStatus;
  /** Mean word confidence of the OCR (0–100); null for typed pages. */
  confidence: number | null;
  /** Share of the page's typed characters that are not readable text (0–1). */
  garbled: number;
  columns: number;
  /** Read by OCR: the share of what is printed on the page that is not words (0–1). */
  pictures?: number;
  blocks: RawBlock[];
};

export type ReadPagesResult =
  | { ok: true; pageCount: number; pages: RawPage[] }
  /** `unavailable`: the reader itself did not run; `busy`: other documents kept it busy; the others are about the file. */
  | { ok: false; reason: 'encrypted' | 'malformed' | 'timeout' | 'memory' | 'unavailable' | 'busy' | 'aborted' };
export type ReadPages = (bytes: Uint8Array, options: { first: number; last: number; stepMs: number; killMs: number; signal?: AbortSignal }) => Promise<ReadPagesResult>;

type Line = { type: string; version?: number; pageCount?: number; reason?: string } & Partial<RawPage>;
type Run = { lines: Line[]; code: number | null; stopped: 'timeout' | 'aborted' | 'output' | null };

function run(config: PdfReaderConfig, args: string[], input: Uint8Array | null, killMs: number, signal?: AbortSignal): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(config.python, ['-I', SCRIPT, ...args], {
      // Its own process group, so that a run is stopped together with Tesseract.
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { PDF_READER_DIR: config.directory, PATH: process.env.PATH ?? '', LC_ALL: 'C.UTF-8' },
    });
    const lines: Line[] = [];
    let rest: Buffer[] = [];
    let size = 0;
    let stopped: Run['stopped'] = null;
    let settled = false;
    const stop = (reason: NonNullable<Run['stopped']>) => {
      if (stopped || settled) return;
      stopped = reason;
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };
    const timer = setTimeout(() => stop('timeout'), killMs);
    const onAbort = () => stop('aborted');
    signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({ lines, code, stopped });
    };
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT_BYTES) return stop('output');
      let start = 0;
      for (let end = chunk.indexOf(10, start); end >= 0; end = chunk.indexOf(10, start)) {
        rest.push(chunk.subarray(start, end));
        try {
          lines.push(JSON.parse(Buffer.concat(rest).toString('utf8')) as Line);
        } catch {
          stop('output');
        }
        rest = [];
        start = end + 1;
      }
      if (start < chunk.length) rest.push(chunk.subarray(start));
    });
    child.once('error', () => finish(null));
    child.once('close', (code) => finish(code));
    // The process may refuse the file or be stopped before it has read all of it.
    child.stdin.on('error', () => undefined);
    child.stdin.end(input ?? undefined);
    if (signal?.aborted) onAbort();
  });
}

export function createPdfReader(config: PdfReaderConfig): ReadPages {
  const withSlot = createSlots(1);
  return async (bytes, { first, last, stepMs, killMs, signal }) => {
    const deadline = Date.now() + killMs;
    // Waiting for other documents never eats into the time a page may need.
    const waiting = AbortSignal.timeout(Math.max(500, killMs - FULL_RUN_MS));
    try {
      return await withSlot(
        async (): Promise<ReadPagesResult> => {
          const left = deadline - Date.now();
          const args = ['--first', String(first), '--last', String(last), '--budget-ms', String(Math.max(1, Math.min(stepMs, left - 1000))), '--memory-mb', String(config.memoryMb)];
          const { lines, code, stopped } = await run(config, args, bytes, left, signal);
          if (stopped === 'aborted') return { ok: false, reason: 'aborted' };
          const refused = lines.find((line) => line.type === 'refused');
          if (refused) return { ok: false, reason: refused.reason === 'encrypted' ? 'encrypted' : 'malformed' };
          const document = lines.find((line) => line.type === 'document');
          if (!document?.pageCount || document.version !== OUTPUT_VERSION) return { ok: false, reason: stopped === 'timeout' ? 'timeout' : code === 77 ? 'memory' : 'unavailable' };
          const pages = lines.filter((line): line is Line & RawPage => line.type === 'page').map(({ page, source, status, confidence, garbled, columns, pictures, blocks }): RawPage => ({ page, source, status, confidence, garbled, columns, ...(pictures ? { pictures } : {}), blocks }));
          // The first page alone was too much (memory, or more than a page's time): it counts as read, without content, and
          // reading goes on with the next one. After a short run it is tried again instead.
          if (!pages.length && first <= document.pageCount && (stopped !== 'timeout' || left >= Math.min(FULL_RUN_MS, config.killMs) - 1000)) pages.push({ page: first, source: 'none', status: stopped === 'timeout' ? 'timeout' : 'error', confidence: null, garbled: 0, columns: 1, blocks: [] });
          return { ok: true, pageCount: document.pageCount, pages };
        },
        signal ? AbortSignal.any([signal, waiting]) : waiting,
      );
    } catch (error) {
      if (error instanceof SlotWaitAborted) return { ok: false, reason: signal?.aborted ? 'aborted' : 'busy' };
      throw error;
    }
  };
}

/** Whether the reader is complete (its libraries, Tesseract and both languages), and its guards. Run when the API starts. */
export async function checkPdfReader(config: PdfReaderConfig): Promise<{ ok: true; guards: Record<string, string> } | { ok: false }> {
  const { lines, code } = await run(config, ['--check'], null, 20_000);
  const check = lines.find((line) => line.type === 'check') as { guards?: Record<string, string> } | undefined;
  return code === 0 && check ? { ok: true, guards: check.guards ?? {} } : { ok: false };
}
