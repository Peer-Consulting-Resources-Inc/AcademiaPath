import type { FastifyBaseLogger } from 'fastify';
import type { courseDocuments } from '../db/schema/index.js';
import type { extractInWorker } from './extraction.js';
import type { DocumentStorage } from './storage.js';
import { readStoredDocument } from './stored-file.js';

export type StoredPdfReader = { storage: DocumentStorage; extract: typeof extractInWorker };

/**
 * AP-REBUILD-01 C1: a PDF uploaded before its tables were looked for gets them when its study content is built again: the
 * stored original is read once more, and its tables are used while its text is still exactly the stored one. Nothing is
 * stored (document records never change), and a file that cannot be read now is built as before, without tables.
 */
export async function withTables<T extends typeof courseDocuments.$inferSelect>(document: T, { storage, extract }: StoredPdfReader, timeoutMs: number, log: FastifyBaseLogger): Promise<T> {
  if (document.format !== 'pdf' || !document.structure || document.structure.tables || timeoutMs < 1000) return document;
  const where = { activityId: document.activityId, documentId: document.id };
  try {
    const again = await extract(await readStoredDocument(storage, document, log, where), 'pdf', timeoutMs);
    const tables = again.ok ? again.structure?.tables : undefined;
    const same = again.ok && again.segments.length === document.segments.length && again.segments.every((segment, index) => segment.text === document.segments[index]!.text);
    if (tables && same) return { ...document, structure: { ...document.structure, tables } };
    log.warn({ ...where, reason: again.ok ? 'text_differs' : again.code }, 'Stored PDF read again without a result: its tables are left as text');
  } catch (error) {
    log.warn({ ...where, err: error }, 'Stored PDF could not be read again: its tables are left as text');
  }
  return document;
}
