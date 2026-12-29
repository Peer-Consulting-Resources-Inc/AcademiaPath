import { and, asc, eq, isNotNull, notInArray, sql } from 'drizzle-orm';
import { lessonText } from '../content/lesson.js';
import type { Database } from '../db/client.js';
import { activities, sections } from '../db/schema/index.js';
import { readablePages } from './page-text.js';
import { approvedLessons, minimumMatches, searchApprovedDocumentPages, type SegmentLocation, type TutorScope } from './retrieval.js';
import { detectLanguage, matchedTerms, splitPassages, TUTOR_LIMITS, type SourceLanguage } from './text.js';

type Executor = Pick<Database, 'select' | 'execute'>;

/**
 * Bounds of what one guided-tutor request reads (far above the demo courses; documented limitation). AP-TUTOR-02: a
 * document contributes at most `documentChars` characters (and TUTOR_LIMITS.passagesPerLesson passages), drawn from up
 * to `documentParts` evenly spaced pages of the WHOLE document, never only its beginning; topic questions search every
 * page (searchApprovedDocumentPages).
 */
export const MATERIAL_LIMITS = { materials: 100, documentChars: 20_000, documentParts: 40, quizzes: 20 } as const;

/** A passage of an approved document and the page (slide, paragraph) it is on. */
export type DocumentPassage = { text: string; location: SegmentLocation };

/**
 * One approved learning material the caller may read: a lesson (`page`, its approved text) or a document
 * (`file`, the extracted text of the exact document version that was approved). Never a working copy.
 */
export type Material = {
  activityId: string;
  sectionId: string;
  sectionTitle: string;
  type: 'page' | 'file';
  title: string;
  text: string;
  language: SourceLanguage;
  /** Position in course order (sections, then activities). */
  order: number;
  /** AP-TUTOR-02, documents only: the passages chosen across the whole document, in document order, with their pages. */
  passages?: DocumentPassage[];
};

/** Facts about an approved quiz that a student may already see before attempting it — never its questions. */
export type QuizInfo = {
  activityId: string;
  sectionId: string;
  sectionTitle: string;
  title: string;
  questionCount: number;
  attemptLimit: number;
  timeLimitMinutes: number | null;
  passingScorePercent: number | null;
};

/**
 * Approved, readable materials of one course in course order: two indexed queries (activities with their
 * sections, then the referenced documents' extracted text). Students only reach visible content outside
 * sections a prerequisite still locks (the same scope as the existing tutor retrieval).
 */
export async function loadMaterials(executor: Executor, scope: TutorScope): Promise<Material[]> {
  const rows = await executor
    .select({
      activityId: activities.id,
      sectionId: activities.sectionId,
      sectionTitle: sections.title,
      type: activities.type,
      title: activities.approvedTitle,
      config: activities.approvedConfig,
    })
    .from(activities)
    .innerJoin(sections, eq(sections.id, activities.sectionId))
    .where(approvedLessons(scope, ['page', 'file']))
    .orderBy(asc(sections.position), asc(sections.id), asc(activities.position), asc(activities.id))
    .limit(MATERIAL_LIMITS.materials);

  const documents = await documentPassages(
    executor,
    rows.filter((row) => row.type === 'file').map((row) => row.activityId),
  );

  const materials: Material[] = [];
  rows.forEach((row, order) => {
    let text = '';
    let passages: DocumentPassage[] | undefined;
    if (row.type === 'page') {
      // AP-CONTENT-01: the plain text of a Markdown lesson (never its Markdown syntax); plain lessons as written.
      text = lessonText(row.config).plainText;
    } else {
      // Only the pages of the document this activity's approved version points at (documentPassages checks it).
      passages = documents.get(row.activityId) ?? [];
      text = passages.map((passage) => passage.text).join('\n\n');
    }
    if (!text.trim() || !row.title) return; // missing or empty material is skipped, never invented
    materials.push({
      activityId: row.activityId,
      sectionId: row.sectionId,
      sectionTitle: row.sectionTitle,
      type: row.type as Material['type'],
      title: row.title,
      text,
      // AP-TUTOR-02: from the material's own text (for a document, passages from all of it), not its first characters.
      language: row.type === 'page' ? detectLanguage(text.slice(0, 4000)) : detectLanguage(text),
      order,
      ...(passages ? { passages } : {}),
    });
  });
  return materials;
}

/**
 * AP-TUTOR-02: passages of each approved document, spread over the whole document. Up to `documentParts` pages are
 * read, evenly spaced (the first page of each part); their passages are then taken in turns (the first passage of every
 * page, then the second, …, longer passages first within a page) until the character or passage budget is reached, and
 * returned in document order. A short document is read whole. Deterministic, so the practice questions built from it can
 * be rebuilt when they are checked.
 */
async function documentPassages(executor: Executor, activityIds: string[]): Promise<Map<string, DocumentPassage[]>> {
  const out = new Map<string, DocumentPassage[]>();
  if (!activityIds.length) return out;
  const parts = MATERIAL_LIMITS.documentParts;
  const result = await executor.execute(sql`
    SELECT activity_id, document_id AS "documentId", segment_index, kind, label, text FROM (
      SELECT p.activity_id, p.document_id, p.segment_index, p.kind, p.label, p.text,
        row_number() OVER (PARTITION BY p.activity_id ORDER BY p.segment_index) - 1 AS position,
        count(*) OVER (PARTITION BY p.activity_id) AS total
      FROM document_search_pages p
      JOIN activities a ON a.id = p.activity_id
      WHERE p.activity_id IN (${sql.join(activityIds.map((id) => sql`${id}`), sql`, `)})
        AND p.document_id::text = a.approved_config ->> 'documentId'
    ) pages
    WHERE position = 0 OR (position * ${parts}) / total <> ((position - 1) * ${parts}) / total
    ORDER BY activity_id, segment_index`);
  type Page = { location: SegmentLocation; passages: Array<{ text: string; index: number }> };
  const byActivity = new Map<string, Page[]>();
  const wordCount = (text: string) => text.split(/\s+/).length;
  for (const row of await readablePages(executor, result.rows as Array<{ activity_id: string; documentId: string; segment_index: number; kind: string; label: string; text: string }>)) {
    const pages = byActivity.get(row.activity_id) ?? [];
    // Within a page, substantive passages are taken first (a title alone is rarely the passage to quote).
    const passages = splitPassages(row.text).map((text, index) => ({ text, index }));
    passages.sort((a, b) => Number(wordCount(b.text) >= 8) - Number(wordCount(a.text) >= 8) || a.index - b.index);
    pages.push({ location: { segmentIndex: row.segment_index, kind: row.kind as SegmentLocation['kind'], label: row.label }, passages });
    byActivity.set(row.activity_id, pages);
  }
  for (const [activityId, pages] of byActivity) {
    const chosen: Array<DocumentPassage & { page: number; index: number }> = [];
    let characters = 0;
    let full = false;
    for (let turn = 0; !full; turn += 1) {
      let added = false;
      for (const [page, entry] of pages.entries()) {
        const passage = entry.passages[turn];
        if (!passage) continue;
        if (chosen.length >= TUTOR_LIMITS.passagesPerLesson || characters + passage.text.length > MATERIAL_LIMITS.documentChars) {
          full = true;
          break;
        }
        chosen.push({ text: passage.text, location: entry.location, page, index: passage.index });
        characters += passage.text.length;
        added = true;
      }
      if (!added) break;
    }
    // Document order (page, then position within the page) for the passages actually used.
    chosen.sort((a, b) => a.page - b.page || a.index - b.index);
    out.set(activityId, chosen.map(({ text, location }) => ({ text, location })));
  }
  return out;
}

/** AP-TUTOR-02: a topic match in an approved document, anywhere in it (the guided tutor's typed questions). */
export type DocumentHit = { activityId: string; passage: string; score: number; location: SegmentLocation };

/**
 * AP-TUTOR-02: the best passage of each best-ranked page of the approved documents in scope (whole documents, indexed
 * search). A page qualifies when one passage holds enough of the terms (the same rule as lessons).
 */
export async function searchDocumentHits(executor: Executor, scope: TutorScope, terms: string[]): Promise<DocumentHit[]> {
  const needed = minimumMatches(terms);
  const hits: DocumentHit[] = [];
  for (const page of await searchApprovedDocumentPages(executor, scope, terms)) {
    let best: { passage: string; score: number } | null = null;
    for (const passage of splitPassages(page.body)) {
      const score = matchedTerms(passage, terms);
      if (score > (best?.score ?? 0)) best = { passage, score };
    }
    if (best && best.score >= needed && page.location) hits.push({ activityId: page.activityId, ...best, location: page.location });
  }
  return hits;
}

/**
 * Approved quizzes the caller may see, with the facts shown on a quiz page (number of questions, attempts, time
 * limit, passing score). Computed in SQL from the approved version, so questions and answer keys never leave the
 * database.
 */
export async function loadQuizzes(executor: Executor, scope: TutorScope): Promise<QuizInfo[]> {
  const config = activities.approvedConfig;
  const rows = await executor
    .select({
      activityId: activities.id,
      sectionId: activities.sectionId,
      sectionTitle: sections.title,
      title: activities.approvedTitle,
      questionCount: sql<number>`coalesce(jsonb_array_length(${config} -> 'questions'), 0)`.mapWith(Number),
      attemptLimit: sql<number | null>`(${config} ->> 'attemptLimit')::int`,
      timeLimitMinutes: sql<number | null>`(${config} ->> 'timeLimitMinutes')::int`,
      passingScorePercent: sql<number | null>`(${config} ->> 'passingScorePercent')::int`,
    })
    .from(activities)
    .innerJoin(sections, eq(sections.id, activities.sectionId))
    .where(
      and(
        eq(sections.courseId, scope.courseId),
        eq(activities.type, 'quiz'),
        isNotNull(config),
        isNotNull(activities.approvedTitle),
        scope.includeHidden ? undefined : and(eq(sections.isVisible, true), eq(activities.isVisible, true)),
        scope.excludedSectionIds.length ? notInArray(sections.id, scope.excludedSectionIds) : undefined,
      ),
    )
    .orderBy(asc(sections.position), asc(sections.id), asc(activities.position), asc(activities.id))
    .limit(MATERIAL_LIMITS.quizzes);
  return rows.map((row) => ({
    activityId: row.activityId,
    sectionId: row.sectionId,
    sectionTitle: row.sectionTitle,
    title: row.title ?? '',
    questionCount: row.questionCount,
    attemptLimit: row.attemptLimit ?? 1,
    timeLimitMinutes: row.timeLimitMinutes ?? null,
    passingScorePercent: row.passingScorePercent ?? null,
  }));
}
