/**
 * AP-PROG-02 exam-prep content of a certification course home, taken from approved study packs only: the mock exam's
 * settings, the cheat sheet, "How to tackle the questions" and "Commonly confused pairs". Every sentence is the
 * document's own (or the course team's), exactly as the study reader shows it; nothing is written or guessed here, and
 * excluded items never appear because everything is read through the student views.
 */
import { courseMockExam } from '../study-packs/course-exam.js';
import type { CoursePack } from '../study-packs/course-packs.js';
import type { Block } from '../study-packs/types.js';
import { studentModule, studentOutline } from '../study-packs/views.js';

/** Every mock exam question has four options (study pack schema). */
const MOCK_EXAM_ANSWERS = 4;
const LIMITS = { tackle: 10, tackleItems: 15, pairs: 30 } as const;

const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ');

/** Headings (EN/ES) of a document's own advice on answering exam questions. */
const TACKLE_HEADINGS = [
  /\bhow to (?:tackle|answer|approach|read) (?:the |your |an? )?(?:(?:exam|test|multiple[- ]choice|scenario) )*questions?\b/,
  /\b(?:exam|test)(?:[- ]taking)? (?:tips|strategy|strategies|techniques?|advice)\b/,
  /\b(?:tips|strategy|strategies|techniques?|advice) for (?:taking |passing )?(?:the |your )?(?:exam|test)\b/,
  /\bcomo (?:abordar|responder|contestar|resolver|leer) (?:las |los |el )?(?:preguntas|examen|examenes)\b/,
  /\b(?:consejos|estrategias?|tecnicas?|recomendaciones) (?:para|de|en) (?:(?:rendir|responder|aprobar|resolver) )?(?:el |la |las |los )?(?:examen|examenes|prueba|preguntas)\b/,
];
export const isTackleHeading = (title: string | null) => title !== null && TACKLE_HEADINGS.some((pattern) => pattern.test(plain(title)));

/** Final assessments are recognised by their own (or their section's) title, EN/ES: "Final exam", "Evaluación final"… */
const FINAL_WORK = /\b(?:exam|examination|test|quiz|evaluation|assessment|project|assignment|paper|evaluacion|examen|prueba|cuestionario|proyecto|trabajo|tarea|entrega)\b/;
export const isFinalTitle = (title: string) => {
  const text = plain(title);
  return /\bfinal(?:es)?\b/.test(text) && FINAL_WORK.test(text);
};

export type ExamFactValues = { questionCount: number; timeLimitMinutes: number; passPercent: number; answersPerQuestion: number };
export type MockExamFacts = ExamFactValues & { activityId: string; title: string };

/** The course's mock exam (AP-REBUILD-01 C1: it draws on every module); null when no document has questions. */
export function mockExamFacts(packs: readonly CoursePack[]): MockExamFacts | null {
  const start = packs.find(({ pack }) => studentOutline(pack).mockExam.questionCount > 0);
  if (!start) return null;
  const { questionCount, timeLimitMinutes, passPercent } = courseMockExam(packs);
  return { questionCount, timeLimitMinutes, passPercent, answersPerQuestion: MOCK_EXAM_ANSWERS, activityId: start.activityId, title: start.title };
}

/** The modules of a pack as students read them (visible sections, points and terms only). */
const modulesOf = (entry: CoursePack) => studentOutline(entry.pack).modules.flatMap((module) => studentModule(entry.pack, module.id) ?? []);

function linesOf(block: Block): string[] {
  if (block.kind === 'bullets' || block.kind === 'steps') return block.items;
  if (block.kind === 'cards') return block.items.map((item) => `${item.title}: ${item.text}`);
  return block.kind === 'paragraph' ? [block.text] : [];
}

/**
 * "How to tackle the questions": the text under a module, section or heading of an approved pack whose own title says
 * so. Empty when no document has one.
 */
export function tackleAdvice(packs: readonly CoursePack[]) {
  return packs
    .flatMap((entry) =>
      modulesOf(entry).flatMap((module) =>
        module.sections.flatMap((section) => {
          const whole = isTackleHeading(module.title) || isTackleHeading(section.chapter) || isTackleHeading(section.title);
          let title = section.title ?? section.chapter ?? module.title;
          let inside = whole;
          const items: string[] = [];
          for (const block of section.cards.flatMap((card) => card.blocks)) {
            if (block.kind === 'heading' && !whole) {
              inside = isTackleHeading(block.text);
              if (inside && !items.length) title = block.text;
            } else if (inside) items.push(...linesOf(block));
          }
          return items.length ? [{ activityId: entry.activityId, sectionId: section.id, language: entry.pack.language, title, items: items.slice(0, LIMITS.tackleItems) }] : [];
        }),
      ),
    )
    .slice(0, LIMITS.tackle);
}

/** "Commonly confused pairs": the documents' own "A vs B" comparisons, in reading order. */
export function confusedPairs(packs: readonly CoursePack[]) {
  return packs
    .flatMap((entry) =>
      modulesOf(entry).flatMap((module) =>
        module.sections.flatMap((section) =>
          section.cards
            .flatMap((card) => card.blocks)
            .flatMap((block) => (block.kind === 'comparison' ? [{ id: block.id, activityId: entry.activityId, sectionId: section.id, language: entry.pack.language, items: block.items }] : [])),
        ),
      ),
    )
    .slice(0, LIMITS.pairs);
}

/** The cheat sheet: per document (a module of the course, numbered through it), a card per reader section with its key points and key terms (empty ones left out). */
export function cheatSheet(packs: readonly CoursePack[]) {
  return packs.flatMap((entry, index) => {
    const termSection = new Map(entry.pack.modules.flatMap((module) => module.keyTerms.map((term) => [term.id, term.sectionId] as const)));
    const cards = modulesOf(entry).flatMap((module) => {
      // A term whose own section was left out goes with the module's first section, as the reader lists it per module.
      const shown = new Set(module.sections.map((section) => section.id));
      const home = (termId: string) => (shown.has(termSection.get(termId) ?? '') ? termSection.get(termId) : module.sections[0]?.id);
      return module.sections.flatMap((section) => {
        const keyPoints = section.keyPoints.map(({ id, text }) => ({ id, text }));
        const terms = module.keyTerms.filter((term) => home(term.id) === section.id).map(({ id, term, definition }) => ({ id, term, definition }));
        return keyPoints.length || terms.length ? [{ sectionId: section.id, moduleNumber: index + 1, moduleTitle: module.title, title: section.title, keyPoints, terms }] : [];
      });
    });
    return cards.length ? [{ activityId: entry.activityId, courseSectionId: entry.sectionId, title: entry.title, language: entry.pack.language, cards }] : [];
  });
}
