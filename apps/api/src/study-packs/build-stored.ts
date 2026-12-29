import type { FastifyBaseLogger } from 'fastify';
import type { AppConfig } from '../config.js';
import type { courseDocuments } from '../db/schema/index.js';
import { extractInWorker } from '../documents/extraction.js';
import type { DocumentStorage } from '../documents/storage.js';
import { withTables } from '../documents/stored-tables.js';
import { buildInWorker, studyPackInput, type BuildOutcome } from './build.js';
import type { CourseTerm } from './types.js';

export type PackBuildOptions = { storage: DocumentStorage; extract?: typeof extractInWorker; buildPack?: typeof buildInWorker };

/** Kept free in a request's time budget after its last build, for storing it and answering. */
export const BUILD_MARGIN_MS = 1500;

/**
 * Builds the study pack of a document that is already stored. A request answers within the upload time budget (below the
 * web proxy's timeout), so reading an older PDF once more for its tables takes at most a third of `budgetMs`.
 */
export function storedPackBuilder({ storage, extract = extractInWorker, buildPack = buildInWorker }: PackBuildOptions, limits: AppConfig['documents']) {
  return async (document: typeof courseDocuments.$inferSelect, restoredPages: number[], courseTerms: CourseTerm[], log: FastifyBaseLogger, budgetMs = limits.uploadTimeoutMs - BUILD_MARGIN_MS): Promise<BuildOutcome> => {
    const deadline = Date.now() + budgetMs;
    const complete = await withTables(document, { storage, extract }, Math.min(limits.extractionTimeoutMs, Math.round(budgetMs / 3)), log);
    return buildPack(studyPackInput(complete, restoredPages, courseTerms), Math.min(limits.studyPackTimeoutMs, deadline - Date.now()));
  };
}
