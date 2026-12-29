import { and, asc, desc, eq, inArray, isNotNull, notInArray, sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { activities, documentSearchPages, SEARCH_ACCENTED, SEARCH_UNACCENTED, sections } from '../db/schema/index.js';
import { readablePages } from './page-text.js';
import { detectLanguage, excerpt, keyTerms, matchedTerms, passageLanguage, splitPassages, TUTOR_LIMITS, type SourceLanguage } from './text.js';

type Executor = Pick<Database, 'select'>;

/**
 * Which approved lessons the caller may read: always one course; students only visible ones, outside
 * sections that are still locked by a prerequisite.
 */
export type TutorScope = { courseId: string; includeHidden: boolean; excludedSectionIds: string[] };

/** AP-TUTOR-02: where in a document a passage is: the extraction's segment (page, slide or paragraph) and its label. */
export type SegmentLocation = { segmentIndex: number; kind: 'page' | 'slide' | 'paragraph'; label: string };

export type TutorSource = {
  activityId: string;
  sectionId: string;
  title: string;
  excerpt: string;
  sourceLanguage: SourceLanguage;
  keyTerms: string[];
  /** Only for a passage of an approved document (AP-TUTOR-02). */
  location?: SegmentLocation;
};

/** An approved lesson, or one page (slide, paragraph) of an approved document with its location. */
type LessonRow = { activityId: string; sectionId: string; title: string | null; body: string; location?: SegmentLocation };

/** AP-TUTOR-02: bounds of a search over approved documents: the best-ranked pages, before passages are chosen. */
export const DOCUMENT_LIMITS = { candidatePages: 30 } as const;

// Accent folding in SQL (both cases, because lower() may not fold non-ASCII under the C collation).
const SQL_ACCENTED = SEARCH_ACCENTED;
const SQL_UNACCENTED = SEARCH_UNACCENTED;

/**
 * Only the approved copy of a lesson is ever read: working copies and other activity types are not. AP-CONTENT-01: a
 * Markdown lesson is searched and quoted through its stored plain text (no Markdown syntax); plain lessons through the body.
 */
const approvedBody = sql<string>`coalesce(${activities.approvedConfig} ->> 'plainText', ${activities.approvedConfig} ->> 'body', '')`;

/**
 * Approved lessons in exactly one course. Only `page` activities with an approved version are
 * considered, and only their approved title and text. Draft, submitted and returned working copies,
 * quizzes (and answer keys), assignments, submissions, grades, review comments and audit entries
 * are stored in other columns or tables and are never read here. Students see visible lessons in
 * visible sections only. AP-030D: the guided tutor also reads approved documents (`file`), whose approved
 * version points at one immutable extracted text.
 */
export function approvedLessons(scope: TutorScope, types: ReadonlyArray<'page' | 'file'> = ['page']) {
  return and(
    eq(sections.courseId, scope.courseId),
    types.length === 1 ? eq(activities.type, types[0]!) : inArray(activities.type, [...types]),
    isNotNull(activities.approvedConfig),
    isNotNull(activities.approvedTitle),
    isNotNull(activities.approvedAt),
    scope.includeHidden ? undefined : and(eq(sections.isVisible, true), eq(activities.isVisible, true)),
    scope.excludedSectionIds.length ? notInArray(sections.id, scope.excludedSectionIds) : undefined,
  );
}

/** PostgreSQL full-text search (simple dictionary, accent-folded, prefix terms) over approved lessons. */
export async function searchApprovedLessons(db: Executor, scope: TutorScope, terms: string[]): Promise<LessonRow[]> {
  if (!terms.length) return [];
  // Terms contain only [a-z0-9] (see searchTerms), so this tsquery string cannot carry operators.
  const query = terms.map((term) => `${term}:*`).join(' | ');
  const document = sql`to_tsvector('simple', lower(translate(coalesce(${activities.approvedTitle}, '') || ' ' || ${approvedBody}, ${SQL_ACCENTED}, ${SQL_UNACCENTED})))`;
  const tsQuery = sql`to_tsquery('simple', ${query})`;
  const rank = sql<number>`ts_rank(${document}, ${tsQuery})`;
  return db
    .select({ activityId: activities.id, sectionId: activities.sectionId, title: activities.approvedTitle, body: approvedBody })
    .from(activities)
    .innerJoin(sections, eq(sections.id, activities.sectionId))
    .where(and(approvedLessons(scope), sql`${document} @@ ${tsQuery}`))
    .orderBy(desc(rank), asc(sections.position), asc(activities.position), asc(activities.id))
    .limit(TUTOR_LIMITS.candidateLessons);
}

/**
 * AP-TUTOR-02: the best-ranked pages (slides, paragraphs) of the approved documents in scope, across WHOLE documents.
 * Only the document each activity's approved version points at is read (the search table holds nothing else, and the
 * join checks it again); the same visibility rules as lessons (approvedLessons). Indexed full-text search
 * (document_search_pages.search, GIN), accent-folded prefix terms like the lesson search.
 */
export async function searchApprovedDocumentPages(db: Executor, scope: TutorScope, terms: string[]): Promise<LessonRow[]> {
  if (!terms.length) return [];
  const query = terms.map((term) => `${term}:*`).join(' | ');
  const tsQuery = sql`to_tsquery('simple', ${query})`;
  const rank = sql<number>`ts_rank(${documentSearchPages.search}, ${tsQuery})`;
  const rows = await db
    .select({
      activityId: activities.id,
      sectionId: activities.sectionId,
      title: activities.approvedTitle,
      documentId: documentSearchPages.documentId,
      text: documentSearchPages.text,
      segmentIndex: documentSearchPages.segmentIndex,
      kind: documentSearchPages.kind,
      label: documentSearchPages.label,
    })
    .from(documentSearchPages)
    .innerJoin(activities, eq(activities.id, documentSearchPages.activityId))
    .innerJoin(sections, eq(sections.id, activities.sectionId))
    .where(
      and(
        approvedLessons(scope, ['file']),
        sql`${documentSearchPages.documentId}::text = ${activities.approvedConfig} ->> 'documentId'`,
        sql`${documentSearchPages.search} @@ ${tsQuery}`,
      ),
    )
    .orderBy(desc(rank), asc(sections.position), asc(activities.position), asc(activities.id), asc(documentSearchPages.segmentIndex))
    .limit(DOCUMENT_LIMITS.candidatePages);
  return (await readablePages(db, rows)).map(({ segmentIndex, kind, label, text, activityId, sectionId, title }) => ({ activityId, sectionId, title, body: text, location: { segmentIndex, kind: kind as SegmentLocation['kind'], label } }));
}

/** The first approved lessons in course order (practice prompts without a topic). */
export async function firstApprovedLessons(db: Executor, scope: TutorScope): Promise<LessonRow[]> {
  return db
    .select({ activityId: activities.id, sectionId: activities.sectionId, title: activities.approvedTitle, body: approvedBody })
    .from(activities)
    .innerJoin(sections, eq(sections.id, activities.sectionId))
    .where(approvedLessons(scope))
    .orderBy(asc(sections.position), asc(activities.position), asc(activities.id))
    .limit(TUTOR_LIMITS.citations);
}

/** Questions with three or more significant terms need at least two of them in the same passage. */
export const minimumMatches = (terms: string[]) => (terms.length <= 2 ? 1 : 2);

function toSource(lesson: LessonRow, passage: string, terms: string[]): TutorSource {
  return {
    activityId: lesson.activityId,
    sectionId: lesson.sectionId,
    title: lesson.title ?? '',
    excerpt: excerpt(passage, terms),
    // AP-TUTOR-02: the passage's own language; a passage too short to tell takes its lesson's or page's language.
    sourceLanguage: passageLanguage(passage, detectLanguage(lesson.body)),
    keyTerms: keyTerms(passage),
    ...(lesson.location ? { location: lesson.location } : {}),
  };
}

/**
 * The best passage of each lesson (or document page); a lesson qualifies only when that passage itself contains enough
 * of the search terms (title-only matches do not). At most three sources, best first.
 */
export function selectSources(lessons: LessonRow[], terms: string[]): TutorSource[] {
  const needed = minimumMatches(terms);
  const candidates: Array<{ lesson: LessonRow; passage: string; score: number; order: number }> = [];
  lessons.forEach((lesson, order) => {
    let best: { passage: string; score: number } | null = null;
    for (const passage of splitPassages(lesson.body)) {
      const score = matchedTerms(passage, terms);
      if (score > (best?.score ?? 0)) best = { passage, score };
    }
    if (best && best.score >= needed) candidates.push({ lesson, ...best, order });
  });
  candidates.sort((a, b) => b.score - a.score || a.order - b.order);
  return candidates.slice(0, TUTOR_LIMITS.citations).map((c) => toSource(c.lesson, c.passage, terms));
}

/** Opening passage of each lesson (no search terms). */
export function openingSources(lessons: LessonRow[]): TutorSource[] {
  return lessons.flatMap((lesson) => {
    const [first] = splitPassages(lesson.body);
    return first ? [toSource(lesson, first, [])] : [];
  });
}
