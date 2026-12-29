/**
 * AP-REBUILD-01 C1: the key terms of a course's other modules, which a build may offer as wrong answers when its own
 * document has too few. Only terms students can see are used (never excluded or weak ones), from the study content that is
 * live, else from the draft.
 */
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { activities, sections, studyPacks } from '../db/schema/index.js';
import type { CourseTerm } from './types.js';
import { weakTerms } from './weak-terms.js';

/** `sectionId` is the course section of the document being built: its own study content is left out. */
export async function courseTermsFor(reader: Pick<Database, 'select'>, courseId: string, sectionId: string): Promise<CourseTerm[]> {
  const rows = await reader
    .select({ activityId: studyPacks.activityId, status: studyPacks.status, pack: studyPacks.pack })
    .from(studyPacks)
    .innerJoin(activities, eq(activities.id, studyPacks.activityId))
    .innerJoin(sections, eq(sections.id, activities.sectionId))
    .where(
      and(
        eq(sections.courseId, courseId),
        eq(activities.studyMain, true),
        inArray(studyPacks.status, ['approved', 'draft', 'submitted']),
        ne(activities.sectionId, sectionId),
      ),
    )
    .orderBy(asc(sections.position), asc(sections.id), asc(activities.id));
  const live = new Set(rows.filter((row) => row.status === 'approved').map((row) => row.activityId));
  return rows
    .filter((row) => row.pack && (row.status === 'approved' || !live.has(row.activityId)))
    .flatMap(({ pack }) =>
      pack!.modules
        .filter((module) => !module.excluded)
        .flatMap((module) => {
          const weak = weakTerms(module);
          return module.keyTerms.filter((term) => !term.excluded && !weak.has(term.id)).map(({ term, definition, quote }) => ({ term, definition, quote, language: pack!.language }));
        }),
    );
}
