import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { courseDocuments } from '../db/schema/index.js';
import { ApiProblem } from '../http/errors.js';
import type { DocumentStorage } from './storage.js';

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const errorCode = (error: unknown) => (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'UNKNOWN');

/** AP-040B: storage that cannot be used right now (missing or unwritable directory, not mounted when enforced, I/O errors). */
export const storageUnavailable = () =>
  new ApiProblem(503, 'DOCUMENT_STORAGE_UNAVAILABLE', 'Document storage is temporarily unavailable. Try again later or contact an administrator.');
/** AP-040B: the record exists but its stored file does not: the file is never served, and the cause is logged. */
const fileMissing = () => new ApiProblem(500, 'DOCUMENT_FILE_MISSING', 'The stored file of this document is missing. Contact an administrator.');
/** AP-040B: the stored file no longer matches the SHA-256 recorded at upload: nothing is sent. */
const fileCorrupt = () => new ApiProblem(500, 'DOCUMENT_FILE_CORRUPT', 'The stored file of this document failed its integrity check and cannot be downloaded. Contact an administrator.');

/**
 * A document's stored original, checked against the size and SHA-256 recorded at upload. Diagnostics name the records only
 * (`where`): never the storage key, a path or the file's contents.
 */
export async function readStoredDocument(
  storage: DocumentStorage,
  document: Pick<typeof courseDocuments.$inferSelect, 'storageKey' | 'byteSize' | 'sha256'>,
  log: FastifyBaseLogger,
  where: Record<string, string>,
): Promise<Buffer> {
  let bytes: Buffer;
  try {
    bytes = await storage.read(document.storageKey);
  } catch (error) {
    const code = errorCode(error);
    if (code === 'ENOENT') {
      log.error({ ...where, problem: 'DOCUMENT_FILE_MISSING' }, 'Stored document file is missing');
      throw fileMissing();
    }
    log.error({ ...where, problem: 'DOCUMENT_STORAGE_UNAVAILABLE', errorCode: code }, 'Stored document file could not be read');
    throw storageUnavailable();
  }
  if (bytes.length !== document.byteSize || sha256(bytes) !== document.sha256) {
    log.error({ ...where, problem: 'DOCUMENT_FILE_CORRUPT', storedBytes: bytes.length, expectedBytes: document.byteSize }, 'Stored document file failed its integrity check');
    throw fileCorrupt();
  }
  return bytes;
}
