import { parentPort, workerData } from 'node:worker_threads';
import { buildStudyPack, StudyPackBuildError } from './generator.js';
import type { StudyPackInput } from './types.js';

/**
 * AP-STUDY-01 worker thread entry: builds one study pack from stored extracted text, isolated from the request handlers
 * (the host terminates it on timeout or when it exceeds its heap limit). Pure computation: network access is disabled.
 */
const blocked = () => Promise.reject(new Error('Network access is disabled while building a study pack.'));
globalThis.fetch = blocked as typeof fetch;

const { input } = workerData as { input: StudyPackInput };
const started = performance.now();
try {
  const { json, bytes } = buildStudyPack(input);
  parentPort?.postMessage({ ok: true, json, bytes, buildMs: Math.round(performance.now() - started) });
} catch (error) {
  if (error instanceof StudyPackBuildError) parentPort?.postMessage({ ok: false, code: error.code, message: error.message });
  else parentPort?.postMessage({ ok: false, code: 'error', message: 'The study pack could not be built.' });
}
