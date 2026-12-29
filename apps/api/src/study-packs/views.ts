/**
 * AP-STUDY-01 student views of a study pack: excluded items left out (with the flashcards and questions of an excluded
 * term), and questions without their answer key. Answers are checked one at a time by `checkAnswer`, which returns
 * correctness and the explanations. AP-REBUILD-01 C1: weak key terms are left out the same way, and each section carries
 * its visual blocks; both are decided here, when the pack is read. The views take the pack students read, made of one
 * module per document (see student-pack.ts).
 */
import { MODULE_PRACTICE_QUESTIONS, testSize } from './practice.js';
import { PACK_LIMITS, type Module, type Question, type StudyPack, type TextItem } from './types.js';
import { sectionVisuals } from './visuals.js';
import { weakTerms } from './weak-terms.js';

const studentItem = (item: TextItem) => ({ id: item.id, text: item.text, source: item.source, edited: item.edited });
/**
 * A question as students receive it: never `correct`, never `explanations`, never the term it is about. AP-STUDY-07B:
 * `team` marks a question the course team added.
 */
export const studentQuestion = (question: Question) => ({
  id: question.id,
  kind: question.kind,
  prompt: question.prompt,
  options: [...question.options],
  sectionId: question.sectionId,
  edited: question.edited,
  team: question.origin === 'team',
});

/** AP-STUDY-07B: the mock-exam bank's questions students can be asked (team questions only in the mock exam). */
export const EXAM_BANK_MODULE = 'exam';
const visibleExamBank = (pack: StudyPack) => (pack.examBank ?? []).filter((question) => !question.excluded);

function visible(module: Module) {
  const weak = weakTerms(module);
  const terms = module.keyTerms.filter((term) => !term.excluded && !weak.has(term.id));
  const termIds = new Set(terms.map((term) => term.id));
  const sections = module.sections.filter((section) => !section.excluded);
  // AP-STUDY-07B: a team question is about no key term (termId null); a generated one goes with its term.
  const askable = module.questions.filter((question) => !question.excluded && (question.termId === null || termIds.has(question.termId)));
  // A weak term is not offered as a wrong answer either, while the module keeps a full practice without those questions.
  const weakNames = new Set(module.keyTerms.filter((term) => weak.has(term.id)).map((term) => term.term));
  const clear = askable.filter((question) => !question.explanations.some((explanation) => explanation.term !== null && weakNames.has(explanation.term)));
  const questions = clear.length >= PACK_LIMITS.practiceQuestions ? clear : askable;
  const questionIds = new Set(questions.map((question) => question.id));
  const practiceTests = module.practiceTests
    .map((test) => ({ id: test.id, questionIds: test.questionIds.filter((id) => questionIds.has(id)) }))
    .filter((test) => test.questionIds.length);
  const flashcards = module.flashcards.filter((card) => !card.excluded && termIds.has(card.termId));
  return { terms, sections, questions, questionIds, practiceTests, flashcards };
}

const visibleModules = (pack: StudyPack) => pack.modules.filter((module) => !module.excluded);

export function studentOutline(pack: StudyPack) {
  const modules = visibleModules(pack).map((module) => {
    const shown = visible(module);
    return {
      id: module.id,
      number: module.number,
      title: module.title,
      readingMinutes: module.readingMinutes,
      edited: module.edited,
      sections: shown.sections.map((section) => ({
        id: section.id,
        title: section.title,
        chapter: section.chapter ?? null,
        readingMinutes: section.readingMinutes,
        edited: section.edited,
        segmentIndex: section.source.segmentIndex,
      })),
      keyTermCount: shown.terms.length,
      flashcardCount: shown.flashcards.length,
      questionCount: shown.questions.length,
      practiceQuestionCount: testSize(shown.questions, MODULE_PRACTICE_QUESTIONS),
      practiceTests: shown.practiceTests.map((test) => ({ id: test.id, questionCount: test.questionIds.length })),
    };
  });
  const bank = [...visibleModules(pack).flatMap((module) => visible(module).questions), ...visibleExamBank(pack)];
  return {
    language: pack.language,
    generator: pack.generator,
    generatorVersion: pack.generatorVersion,
    modules,
    mockExam: { questionCount: testSize(bank, pack.mockExam.questionCount || PACK_LIMITS.mockExamMax), timeLimitMinutes: pack.mockExam.timeLimitMinutes, passPercent: pack.mockExam.passPercent },
  };
}

export function studentModule(pack: StudyPack, moduleId: string) {
  const module = visibleModules(pack).find((entry) => entry.id === moduleId);
  if (!module) return null;
  const shown = visible(module);
  const byId = new Map(shown.questions.map((question) => [question.id, question]));
  /** The section's quick check; when a weak key term hides it, another question of the same section. */
  const quickCheckOf = (section: Module['sections'][number]) => {
    if (!section.quickCheckId) return undefined;
    const own = module.questions.find((question) => question.id === section.quickCheckId);
    return byId.get(section.quickCheckId) ?? (own && !own.excluded ? shown.questions.find((question) => question.sectionId === section.id) : undefined);
  };
  return {
    id: module.id,
    number: module.number,
    title: module.title,
    readingMinutes: module.readingMinutes,
    edited: module.edited,
    keyTakeaway: module.keyTakeaway && !module.keyTakeaway.excluded ? studentItem(module.keyTakeaway) : null,
    keyPoints: module.keyPoints.filter((point) => !point.excluded).map(studentItem),
    sections: shown.sections.map((section) => {
      const check = quickCheckOf(section);
      return {
        id: section.id,
        title: section.title,
        chapter: section.chapter ?? null,
        readingMinutes: section.readingMinutes,
        edited: section.edited,
        keyPoints: section.keyPoints.filter((point) => !point.excluded).map(studentItem),
        visuals: sectionVisuals(
          section.cards.flatMap((card) => card.blocks),
          section.title,
        ),
        cards: section.cards,
        quickCheck: check ? studentQuestion(check) : null,
      };
    }),
    keyTerms: shown.terms.map((term) => ({ id: term.id, term: term.term, definition: term.definition, source: term.source, example: term.example, edited: term.edited, team: term.origin === 'team' })),
    flashcards: shown.flashcards.map((card) => ({ id: card.id, kind: card.kind, front: card.front, back: card.back, source: card.source, edited: card.edited, team: card.origin === 'team' })),
    questions: shown.questions.map(studentQuestion),
    practiceTests: shown.practiceTests,
  };
}

/** Checks one answer; null when the question is not visible to students. */
export function checkAnswer(pack: StudyPack, questionId: string, choice: number) {
  for (const questions of [...visibleModules(pack).map((module) => visible(module).questions), visibleExamBank(pack)]) {
    const question = questions.find((entry) => entry.id === questionId);
    if (question) return { questionId, correct: choice === question.correct, correctIndex: question.correct, explanations: question.explanations };
  }
  return null;
}

/** AP-STUDY-02: the sections students can read, in reading order (optionally of one module). */
export function visibleSectionIds(pack: StudyPack, moduleId?: string): string[] {
  return visibleModules(pack)
    .filter((module) => !moduleId || module.id === moduleId)
    .flatMap((module) => module.sections.filter((section) => !section.excluded).map((section) => section.id));
}

/** AP-STUDY-03: what students can practise in a pack: visible questions (with their module), practice tests, flashcards. */
export function practiceIndex(pack: StudyPack) {
  const questions = new Map<string, { question: Question; moduleId: string }>();
  const tests = new Map<string, { moduleId: string; questionIds: string[] }>();
  const cards = new Map<string, string>();
  const cardTerms = new Map<string, string>();
  // AP-STUDY-07B: the mock-exam bank's questions, under the pseudo-module "exam" (never in practice tests).
  for (const question of visibleExamBank(pack)) questions.set(question.id, { question, moduleId: EXAM_BANK_MODULE });
  for (const module of visibleModules(pack)) {
    const shown = visible(module);
    for (const question of shown.questions) questions.set(question.id, { question, moduleId: module.id });
    for (const test of shown.practiceTests) tests.set(test.id, { moduleId: module.id, questionIds: test.questionIds });
    for (const card of shown.flashcards) {
      cards.set(card.id, module.id);
      cardTerms.set(card.id, card.termId);
    }
  }
  const modules = visibleModules(pack).map((module) => {
    const shown = visible(module);
    return {
      id: module.id,
      number: module.number,
      title: module.title,
      readingMinutes: module.readingMinutes,
      sections: shown.sections.map((section) => section.id),
      outline: shown.sections.map((section) => ({ id: section.id, title: section.title, readingMinutes: section.readingMinutes })),
      questionCount: shown.questions.length,
      practiceQuestionCount: testSize(shown.questions, MODULE_PRACTICE_QUESTIONS),
    };
  });
  return { questions, tests, cards, cardTerms, modules };
}
