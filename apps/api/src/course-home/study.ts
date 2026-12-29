/**
 * AP-REBUILD-01 C1: the study part of a course home, from the approved study packs a student can read. Modules are
 * numbered through the whole course (packs in course order), and a module is done when every section of it is read.
 */
import type { CoursePack, packSummaries } from '../study-packs/course-packs.js';
import { courseMockExam } from '../study-packs/course-exam.js';
import { studentOutline } from '../study-packs/views.js';

type PackView = Awaited<ReturnType<typeof packSummaries>>[number];

export function studyHome(packs: readonly CoursePack[], views: readonly PackView[]) {
  const modules = views.flatMap(({ summary }) => summary.modules.map((module) => ({ summary, module }))).map((entry, index) => ({ ...entry, number: index + 1 }));
  if (!modules.length) return null;
  const done = ({ module }: (typeof modules)[number]) => module.readCount === module.sectionCount;
  // The module being read: where the reader last was, else the next one after it that still has something to read.
  const recent = views.filter((view) => view.openedAt !== null).sort((a, b) => b.openedAt!.getTime() - a.openedAt!.getTime())[0]?.summary;
  const last = recent?.continue ? modules.findIndex((entry) => entry.summary === recent && entry.module.id === recent.continue!.moduleId) : -1;
  const ordered = last < 0 ? modules : [...modules.slice(last), ...modules.slice(0, last)];
  const current = ordered.find((entry) => !done(entry));
  const exam = courseMockExam(packs);
  // The mock exam is the course's: it opens from the first module that has questions.
  const start = packs.find((entry) => studentOutline(entry.pack).mockExam.questionCount > 0);
  return {
    moduleCount: modules.length,
    doneCount: modules.filter(done).length,
    sectionCount: modules.reduce((sum, { module }) => sum + module.sectionCount, 0),
    readCount: modules.reduce((sum, { module }) => sum + module.readCount, 0),
    current: current
      ? {
          activityId: current.summary.activityId,
          language: current.summary.language,
          moduleId: current.module.id,
          number: current.number,
          title: current.module.title,
          readCount: current.module.readCount,
          sectionCount: current.module.sectionCount,
          remainingMinutes: current.module.remainingMinutes,
          nextSection: current.module.nextSection,
          started: current.module.readCount > 0 || (last >= 0 && ordered[0] === current),
        }
      : null,
    practice: {
      moduleCount: modules.filter(({ module }) => module.questionCount > 0).length,
      questionCount: modules.reduce((sum, { module }) => sum + module.questionCount, 0),
    },
    exam: start && exam.questionCount > 0 ? { activityId: start.activityId, title: start.title, ...exam } : null,
  };
}
