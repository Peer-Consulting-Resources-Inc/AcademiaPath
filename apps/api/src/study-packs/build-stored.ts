import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from '../config.js';
import type { Database } from '../db/client.js';
import type { courseDocuments } from '../db/schema/index.js';
import { extractInWorker } from '../documents/extraction.js';
import { loadRead } from '../documents/reading.js';
import type { DocumentStorage } from '../documents/storage.js';
import { withTables } from '../documents/stored-tables.js';
import { buildFrom, buildInWorker, type BuildOutcome, type BuildWith } from './build.js';
import type { ReadingDeps } from './reading.js';

/** `reading`: the PDF reader (AP-REBUILD-01B), when this instance has one. */
export type PackBuildOptions = { storage: DocumentStorage; extract?: typeof extractInWorker; buildPack?: typeof buildInWorker; reading?: ReadingDeps | null };

/** Kept free in a request's time budget after its last build, for storing it and answering. */
export const BUILD_MARGIN_MS = 1500;

/**
 * Builds the study pack of a document that is already stored: from what the PDF reader read of it (AP-REBUILD-01B),
 * otherwise from its extracted text. A request answers within the upload time budget (below the web proxy's timeout), so
 * reading an older PDF once more for its tables takes at most a third of `budgetMs`.
 */
export function storedPackBuilder({ storage, extract = extractInWorker, buildPack = buildInWorker }: PackBuildOptions, db: Database, limits: AppConfig['documents']) {
  return async (document: typeof courseDocuments.$inferSelect, withThese: BuildWith, log: FastifyBaseLogger, budgetMs = limits.uploadTimeoutMs - BUILD_MARGIN_MS): Promise<BuildOutcome> => {
    const deadline = Date.now() + budgetMs;
    const read = await loadRead(db, document.id);
    const complete = read ? document : await withTables(document, { storage, extract }, Math.min(limits.extractionTimeoutMs, Math.round(budgetMs / 3)), log);
    return buildFrom(buildPack, complete, read, withThese, Math.min(limits.studyPackTimeoutMs, deadline - Date.now()));
  };
}
