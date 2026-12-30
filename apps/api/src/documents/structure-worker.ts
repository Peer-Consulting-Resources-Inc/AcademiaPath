import { parentPort, workerData } from 'node:worker_threads';
import { qualityOf } from './pdf-quality.js';
import { rulesStructurer, segmentsOf, type StructureInput } from './pdf-structure.js';

/**
 * AP-REBUILD-01B worker thread entry: from the pages the PDF reader returned to the structured document, its text and its
 * quality report, isolated from the request handlers (the host ends it on timeout). Pure computation, no network.
 */
globalThis.fetch = (() => Promise.reject(new Error('Network access is disabled while structuring a document.'))) as typeof fetch;

const { input } = workerData as { input: StructureInput };
const content = rulesStructurer.structure(input);
parentPort?.postMessage({ content, segments: segmentsOf(content), quality: qualityOf(input.pages, content) });
