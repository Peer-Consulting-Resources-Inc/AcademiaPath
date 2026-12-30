/**
 * AP-REBUILD-01 C1: a document is one module for the student, whatever chapters the rules (or its bookmarks) found in it.
 * The stored pack keeps its chapters, which the course team edits; every student view reads this one instead: the
 * chapters' sections in a row, each with the name of its chapter, and all terms, flashcards and questions together. Ids
 * stay as they are stored, so progress, notes, answers and staff edits keep their place, and packs built before need no
 * rebuild.
 */
import { isLabelOnly } from './structure.js';
import { fold } from './text.js';
import type { Module, Section, StudyPack, TextItem } from './types.js';

/** The id of a document's only module, in every student view and in new attempts. */
export const DOCUMENT_MODULE = 'm1';
/** Most points of the module page of a document with several chapters. */
const MODULE_POINTS = 6;

/** Whether a section has something to read, not only headings or a chapter's label. */
function readable(section: Section): boolean {
  const blocks = section.cards.flatMap((card) => card.blocks).filter((block) => block.kind !== 'heading');
  if (!blocks.length) return false;
  const [only] = blocks;
  if (blocks.length > 1 || only!.kind !== 'paragraph') return true;
  return !isLabelOnly({ paras: [{ kind: 'text', text: only!.text, number: null, source: only!.source }] });
}

/** The points of the whole document: each other chapter's takeaway first, then every chapter's points in turn. */
function pointsOf(chapters: readonly Module[], takeaway: TextItem | null): TextItem[] {
  const [first] = chapters;
  if (chapters.length === 1) return first!.keyPoints;
  const lists = chapters.map((chapter) => [...(chapter.keyTakeaway && chapter.keyTakeaway !== takeaway ? [chapter.keyTakeaway] : []), ...chapter.keyPoints].filter((point) => !point.excluded));
  const seen = new Set(takeaway ? [fold(takeaway.text)] : []);
  const points: TextItem[] = [];
  for (let round = 0; points.length < MODULE_POINTS && lists.some((list) => list.length > round); round += 1) {
    for (const list of lists) {
      const point = list[round];
      if (!point || points.length >= MODULE_POINTS || seen.has(fold(point.text))) continue;
      seen.add(fold(point.text));
      points.push(point);
    }
  }
  return points;
}

/** The pack as students read it: one module named `title` (the course module's name). */
export function studentPack(pack: StudyPack, title: string): StudyPack {
  const chapters = pack.modules.filter((module) => !module.excluded);
  const [first] = chapters;
  if (!first) return { ...pack, modules: [] };
  const several = chapters.length > 1;
  const sections = chapters.flatMap((chapter) =>
    chapter.sections
      .filter((section) => !section.excluded && readable(section))
      .map((section, index) => ({
        ...section,
        // The text before a chapter's first section title has the chapter's title (packs built before 1.7.0 left it
        // empty), or the module's own name when the document has no titles of its own.
        ...(index === 0 && (!section.title || section.title === chapter.title) ? { title: pack.structureSource === 'single' ? title.trim() || chapter.title : chapter.title } : {}),
        ...(several ? { chapter: chapter.title } : {}),
      })),
  );
  // Nothing to read: no module at all, rather than an empty one.
  if (!sections.length) return { ...pack, modules: [] };
  const takeaway = chapters.map((chapter) => chapter.keyTakeaway).find((item) => item && !item.excluded) ?? null;
  const all = <T>(pick: (chapter: Module) => readonly T[]) => chapters.flatMap((chapter) => pick(chapter));
  return {
    ...pack,
    modules: [
      {
        ...first,
        id: DOCUMENT_MODULE,
        number: 1,
        title: title.trim() || first.title,
        readingMinutes: chapters.reduce((sum, chapter) => sum + chapter.readingMinutes, 0),
        keyTakeaway: takeaway,
        keyPoints: pointsOf(chapters, takeaway),
        sections,
        keyTerms: all((chapter) => chapter.keyTerms),
        flashcards: all((chapter) => chapter.flashcards),
        questions: all((chapter) => chapter.questions),
        practiceTests: all((chapter) => chapter.practiceTests),
        bankIds: all((chapter) => chapter.bankIds),
        edited: chapters.some((chapter) => chapter.edited),
      },
    ],
  };
}
