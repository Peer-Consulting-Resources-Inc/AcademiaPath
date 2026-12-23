import { createSlots, runIsolated, siblingWorker, transferableCopy } from '../workers/isolated.js';
import { failureReport } from './inspect.js';
import { SCORM_LIMITS } from './limits.js';
import type { PlaybackPlan } from './playback.js';
import type { ScormInspectionReport } from './report.js';

const WORKER_URL = siblingWorker('inspect-worker', import.meta.url);
/**
 * One pool for every package-inspection worker in this API process (SCORM here, Common Cartridge in AP-038D): at most
 * SCORM_LIMITS.maxConcurrent run at once, so adding an inspector does not raise the instance's peak memory.
 */
export const withPackageSlot = createSlots(SCORM_LIMITS.maxConcurrent);

/**
 * AP-033B: inspects a SCORM package in a worker thread with a hard time and memory limit (shared isolation with
 * document extraction). Always returns a report; a package that exceeds the limits gets SCORM_INSPECTION_LIMIT.
 */
export async function inspectInWorker(bytes: Uint8Array, options: InspectionOptions = {}): Promise<ScormInspectionReport> {
  return (await inspectForPlaybackInWorker(bytes, options)).report;
}

type InspectionOptions = { fileName?: string | null; timeoutMs?: number };
type InspectionResult = { report: ScormInspectionReport; plan: PlaybackPlan | null };

/** AP-SCORM-02: the same inspection with what playing the package needs (null when it cannot be played). */
export function inspectForPlaybackInWorker(bytes: Uint8Array, options: InspectionOptions = {}): Promise<InspectionResult> {
  const fileName = options.fileName ?? null;
  return withPackageSlot(async () => {
    const copy = transferableCopy(bytes);
    const result = await runIsolated<InspectionResult>(WORKER_URL, { bytes: copy, fileName }, [copy], {
      timeoutMs: options.timeoutMs ?? SCORM_LIMITS.timeoutMs,
      heapMb: SCORM_LIMITS.workerHeapMb,
    });
    if (result.ok) return result.value;
    return { report: failureReport(bytes, fileName, result.reason === 'crash' ? 'SCORM_INSPECTION_FAILED' : 'SCORM_INSPECTION_LIMIT'), plan: null };
  });
}
