import type { StudyPackCourseSummaryItem } from '@/lib/api/types';

/** "Module 3: Phonics", "Unidad 2 – La lectura", "4. Fluency": the module's own number and its name. */
const OWN_NUMBER = /^(?:(?:module|m[oó]dulo|chapter|cap[ií]tulo|unit|unidad)\s+(\d{1,2})(?:\s*[:.)–—-]\s*|\s+)|(\d{1,2})[.)]\s+)(?=\p{L}|[¿¡“"«(])/iu;

export type CourseModule = {
  activityId: string;
  language: 'en' | 'es';
  module: StudyPackCourseSummaryItem['modules'][number];
  item: StudyPackCourseSummaryItem;
  /** The number shown beside the title; null for an unnumbered module among numbered ones (an introduction, say). */
  number: number | null;
  /** The title without the number shown beside it. */
  name: string;
};

const split = (title: string) => {
  const match = OWN_NUMBER.exec(title);
  return match ? { number: Number(match[1] ?? match[2]), name: title.slice(match[0].length) } : { number: null, name: title };
};

/**
 * The modules of a course as students see them, in course order. The professor's own numbers win ("Module 3: …" stays
 * module 3); without any, modules are numbered in order.
 */
export function courseModules(items: readonly StudyPackCourseSummaryItem[]): CourseModule[] {
  const all = items.flatMap((item) => item.modules.map((module) => ({ activityId: item.activityId, language: item.language, module, item, ...split(module.title) })));
  return all.some((entry) => entry.number !== null) ? all : all.map((entry, index) => ({ ...entry, number: index + 1 }));
}

/** Every section marked as read. */
export const isRead = (module: { readCount: number; sectionCount: number }) => module.sectionCount > 0 && module.readCount >= module.sectionCount;
export const percentOf = (part: number, total: number) => (total ? Math.round((part / total) * 100) : 0);
