/**
 * AP-SCORM-02 the files of a SCORM package, read straight from its stored zip. A package is untrusted code, so:
 *
 * - The address holds a random launch token (scorm/attempts.ts); the session cookie is never looked at here, and the
 *   token only reads the files of its own package, for about four hours, while its user may still open the activity.
 * - Every answer carries a CSP sandbox without allow-same-origin or top navigation: the package runs without an origin,
 *   so it has no cookies, no storage of ours and no way to call the rest of the API (see createOriginCheck).
 * - Its pages get the runtime script (scorm/runtime-script.ts), which talks to the player with postMessage only.
 */
import { and, eq, gt } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { pipeline, Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { createInflateRaw } from 'node:zlib';
import { canAsCourseRole, canInCourse, getCourseAccess } from '../auth/authorization.js';
import { activities, scormLaunches, scormPackageFiles, scormPackages, sections, users } from '../db/schema/index.js';
import { openStoredRange, type DocumentStorage } from '../documents/storage.js';
import { sendError } from '../http/errors.js';
import { hashLaunchToken, isLaunchToken } from '../scorm/attempts.js';
import { contentTypeOf, injectRuntime, isHtmlType, parseRange, requestedKey, RUNTIME_PATH } from '../scorm/playback.js';
import { runtimeScript } from '../scorm/runtime-script.js';
import { offeredActivity } from '../scorm/switch.js';

const PREFIX = '/api/v1';
export const SCORM_CONTENT_PATH = `${PREFIX}/scorm-content`;
/** The registered route, as Fastify names it. */
export const SCORM_CONTENT_ROUTE = `${SCORM_CONTENT_PATH}/:launchToken/*`;

export const SCORM_SANDBOX = 'sandbox allow-scripts allow-forms allow-popups';
/** A package version never changes, and the address ends with its launch: the browser keeps every file it has. */
const CACHE = 'private, max-age=31536000, immutable';

type FileRow = typeof scormPackageFiles.$inferSelect;

/** Bytes `start` to `end` of a stream. */
async function* slice(source: Readable, start: number, end: number): AsyncGenerator<Buffer> {
  let at = 0;
  for await (const chunk of source as AsyncIterable<Buffer>) {
    const from = Math.max(0, start - at);
    const to = Math.min(chunk.length, end + 1 - at);
    if (from < to) yield chunk.subarray(from, to);
    at += chunk.length;
    if (at > end) return;
  }
}

export const scormContentRoutes: FastifyPluginAsync<{ storage: DocumentStorage }> = async (app, { storage }) => {
  const { db } = app;

  /** The package this token opens now, or null: unknown, ended, SCORM off, or its user lost access. */
  async function openedPackage(token: string) {
    if (!isLaunchToken(token)) return null;
    const [row] = await db
      .select({
        mode: scormLaunches.mode,
        packageId: scormPackages.id,
        storageKey: scormPackages.storageKey,
        standard: scormPackages.standard,
        activityVisible: activities.isVisible,
        approvedAt: activities.approvedAt,
        sectionVisible: sections.isVisible,
        courseId: sections.courseId,
        user: users,
      })
      .from(scormLaunches)
      .innerJoin(scormPackages, eq(scormPackages.id, scormLaunches.packageId))
      .innerJoin(activities, eq(activities.id, scormLaunches.activityId))
      .innerJoin(sections, eq(sections.id, activities.sectionId))
      .innerJoin(users, eq(users.id, scormLaunches.userId))
      .where(and(eq(scormLaunches.tokenHash, hashLaunchToken(token)), gt(scormLaunches.expiresAt, app.now()), eq(users.isActive, true), offeredActivity()));
    if (!row) return null;
    const access = await getCourseAccess(db, row.user, row.courseId);
    if (!access) return null;
    const allowed = row.mode === 'browse' ? canInCourse(access, 'content.viewUnapproved') : canAsCourseRole(access, 'quiz.attempt') && row.activityVisible && row.sectionVisible && row.approvedAt !== null;
    return allowed ? row : null;
  }

  /** The file's own bytes, decompressed while they are read. */
  async function openFile(storageKey: string, file: FileRow, range: { start: number; end: number } | null): Promise<Readable> {
    if (file.size === 0) return Readable.from([]);
    if (file.method === 0) return openStoredRange(storage, storageKey, file.dataOffset + (range?.start ?? 0), range ? range.end - range.start + 1 : file.size);
    const inflated = pipeline(await openStoredRange(storage, storageKey, file.dataOffset, file.compressedSize), createInflateRaw(), () => undefined);
    return range ? Readable.from(slice(inflated, range.start, range.end)) : inflated;
  }

  async function serve(request: FastifyRequest<{ Params: { launchToken: string; '*': string } }>, reply: FastifyReply) {
    const token = request.params.launchToken;
    const path = request.params['*'];
    reply.headers({
      'content-security-policy': SCORM_SANDBOX,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      // The package's own requests for its files come from its sandbox, whose origin is "null". Never with credentials.
      'access-control-allow-origin': 'null',
      'cache-control': 'no-store',
    });
    const missing = () => sendError(reply, 404, 'NOT_FOUND', 'File not found.');
    const opened = await openedPackage(token);
    if (!opened) return missing();

    if (path === RUNTIME_PATH) return reply.header('cache-control', CACHE).type('text/javascript; charset=utf-8').send(runtimeScript(opened.standard));
    const key = requestedKey(path);
    if (key === null) return missing();
    const [file] = await db.select().from(scormPackageFiles).where(and(eq(scormPackageFiles.packageId, opened.packageId), eq(scormPackageFiles.pathKey, key)));
    if (!file) return missing();

    const etag = `"${opened.packageId}-${file.dataOffset}"`;
    const type = contentTypeOf(path);
    const kept = () => reply.header('cache-control', CACHE).header('etag', etag);
    if (request.headers['if-none-match'] === etag) return kept().code(304).send();
    try {
      if (isHtmlType(type)) {
        const page = await buffer(await openFile(opened.storageKey, file, null));
        return kept().type(type).send(injectRuntime(page, `${SCORM_CONTENT_PATH}/${token}/${RUNTIME_PATH}`));
      }
      const range = parseRange(request.headers.range, file.size);
      if (range === 'invalid') return sendError(reply.header('content-range', `bytes */${file.size}`), 416, 'RANGE_NOT_SATISFIABLE', 'The requested range is outside the file.');
      const stream = await openFile(opened.storageKey, file, range);
      if (range) reply.code(206).header('content-range', `bytes ${range.start}-${range.end}/${file.size}`);
      return kept()
        .type(type)
        .header('accept-ranges', 'bytes')
        .header('content-length', range ? range.end - range.start + 1 : file.size)
        .send(stream);
    } catch (error) {
      // Ids only: never the address, whose token opens the package.
      const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'UNKNOWN';
      request.log.error({ scormContent: { packageId: opened.packageId, errorCode: code } }, 'A stored SCORM package could not be read');
      return sendError(reply.header('cache-control', 'no-store').removeHeader('etag'), 503, 'DOCUMENT_STORAGE_UNAVAILABLE', 'The package cannot be read right now. Try again later.');
    }
  }

  app.get<{ Params: { launchToken: string; '*': string } }>('/scorm-content/:launchToken/*', serve);
};
