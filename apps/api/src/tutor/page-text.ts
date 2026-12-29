import { inArray } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { courseDocuments } from '../db/schema/index.js';
import { runningLinesOf, withoutRunningLines, type RunningLines } from '../documents/running-lines.js';

/** Documents never change, so what repeats on their pages is worked out once (the last documents asked about are kept). */
const CACHED_DOCUMENTS = 200;
const known = new Map<string, RunningLines>();

type PageRow = { documentId: string; kind: string; label: string; text: string };

/**
 * AP-REBUILD-01 C1: the text of document pages as the study assistant reads it: without the headers and footers that
 * repeat from page to page. They are found in the whole document, whichever of its pages are asked for.
 */
export async function readablePages<T extends PageRow>(executor: Pick<Database, 'select'>, pages: readonly T[]): Promise<T[]> {
  const missing = [...new Set(pages.map((page) => page.documentId))].filter((id) => !known.has(id));
  if (missing.length) {
    const documents = await executor.select({ id: courseDocuments.id, segments: courseDocuments.segments }).from(courseDocuments).where(inArray(courseDocuments.id, missing));
    for (const document of documents) known.set(document.id, runningLinesOf(document.segments));
  }
  const readable = pages.map((page) => {
    const running = known.get(page.documentId);
    return running ? { ...page, text: withoutRunningLines({ kind: page.kind as 'page' | 'slide' | 'paragraph', label: page.label, text: page.text }, running) } : page;
  });
  while (known.size > CACHED_DOCUMENTS) known.delete(known.keys().next().value!);
  return readable;
}
