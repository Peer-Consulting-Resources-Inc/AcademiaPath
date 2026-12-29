/**
 * AP-REBUILD-01 C1: the mock exam belongs to the course. It draws on every module a reader can open, whichever document
 * it is started from. A question of another document than the attempt's own is stored as "<pack id>:<question id>", so an
 * attempt keeps the exact revision each of its questions came from.
 */
import { testSize } from './practice.js';
import { PACK_LIMITS, type Question, type StudyPack } from './types.js';
import { practiceIndex } from './views.js';

export type ExamPack = { packId: string; activityId: string; pack: StudyPack };
export type ExamQuestion = { question: Question; moduleId: string };

const SEPARATOR = ':';
export const foreignQuestionId = (packId: string, questionId: string) => `${packId}${SEPARATOR}${questionId}`;
/** The pack of a stored question id; null for one of the attempt's own pack. */
export function packOfQuestion(id: string): string | null {
  const at = id.indexOf(SEPARATOR);
  return at < 0 ? null : id.slice(0, at);
}

/** Every question students can be asked, by module; `own` is the pack the attempt is stored with. */
export function examBank(packs: readonly ExamPack[], own: string): ExamQuestion[] {
  return packs.flatMap(({ packId, pack }) =>
    [...practiceIndex(pack).questions.values()].map(({ question, moduleId }) => ({
      question: packId === own ? question : { ...question, id: foreignQuestionId(packId, question.id) },
      // Modules of the course take turns.
      moduleId: `${packId}/${moduleId}`,
    })),
  );
}

/**
 * The course's mock exam: how many questions it asks and its rules. The settings are those of the first document whose
 * settings the course team changed, else 40 questions in 60 minutes, passing with 65 %. `modules` names the
 * modules it draws on, so nobody takes an exam on one module for the whole course's.
 */
export function courseMockExam(packs: readonly Pick<ExamPack, 'pack'>[]) {
  const usualCount = ({ mockExam }: StudyPack) => mockExam.questionCount === Math.min(PACK_LIMITS.mockExamMax, mockExam.bankSize);
  const changed = packs.find(({ pack }) => !usualCount(pack) || pack.mockExam.timeLimitMinutes !== PACK_LIMITS.mockExamMinutes || pack.mockExam.passPercent !== PACK_LIMITS.mockExamPassPercent)?.pack;
  const banks = packs.map(({ pack }) => [...practiceIndex(pack).questions.values()].map((entry) => entry.question));
  return {
    questionCount: testSize(banks.flat(), changed && !usualCount(changed) ? changed.mockExam.questionCount || PACK_LIMITS.mockExamMax : PACK_LIMITS.mockExamMax),
    timeLimitMinutes: changed?.mockExam.timeLimitMinutes ?? PACK_LIMITS.mockExamMinutes,
    passPercent: changed?.mockExam.passPercent ?? PACK_LIMITS.mockExamPassPercent,
    // A document is one module, named after its course section (student-pack.ts).
    modules: packs.flatMap(({ pack }, index) => (banks[index]!.length ? [pack.modules[0]!.title] : [])),
  };
}
