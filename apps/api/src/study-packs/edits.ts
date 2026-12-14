/**
 * AP-STUDY-01 staff edits of a draft study pack: rename modules and sections, rewrite or exclude key points, key terms,
 * flashcards and questions. A rewritten item is marked `edited` ("edited by the course team"); an excluded item is hidden
 * from students. Pure: returns a new pack and an audit summary (ids and field names, never the text).
 */
import { fold } from './text.js';
import type { Flashcard, KeyTerm, Module, Question, Section, StudyPack, TextItem } from './types.js';

export type StudyPackEdit = {
  target: 'module' | 'section' | 'keyPoint' | 'term' | 'flashcard' | 'question' | 'mockExam';
  id: string;
  excluded?: boolean;
  title?: string;
  text?: string;
  term?: string;
  definition?: string;
  front?: string;
  back?: string;
  prompt?: string;
  options?: string[];
  correct?: number;
  /** AP-STUDY-03: the mock exam's question count (target `mockExam`, id `mockExam`). */
  questionCount?: number;
};

export class StudyPackEditError extends Error {}

const FIELDS: Record<StudyPackEdit['target'], string[]> = {
  module: ['title'],
  section: ['title'],
  keyPoint: ['text'],
  term: ['term', 'definition'],
  flashcard: ['front', 'back'],
  question: ['prompt', 'options', 'correct'],
  mockExam: ['questionCount'],
};
const ALL_FIELDS = ['title', 'text', 'term', 'definition', 'front', 'back', 'prompt', 'options', 'correct', 'questionCount'] as const;
/** The mock exam's largest question count. */
const MOCK_EXAM_MAX = 100;

type Editable = Module | Section | TextItem | KeyTerm | Flashcard | Question;

function index(pack: StudyPack) {
  const items = new Map<string, { target: StudyPackEdit['target']; item: Editable }>();
  for (const module of pack.modules) {
    items.set(`module:${module.id}`, { target: 'module', item: module });
    for (const point of [...(module.keyTakeaway ? [module.keyTakeaway] : []), ...module.keyPoints]) items.set(`keyPoint:${point.id}`, { target: 'keyPoint', item: point });
    for (const section of module.sections) {
      items.set(`section:${section.id}`, { target: 'section', item: section });
      for (const point of section.keyPoints) items.set(`keyPoint:${point.id}`, { target: 'keyPoint', item: point });
    }
    for (const term of module.keyTerms) items.set(`term:${term.id}`, { target: 'term', item: term });
    for (const card of module.flashcards) items.set(`flashcard:${card.id}`, { target: 'flashcard', item: card });
    for (const question of module.questions) items.set(`question:${question.id}`, { target: 'question', item: question });
  }
  return items;
}

const clean = (value: string, field: string) => {
  const text = value.trim();
  if (!text) throw new StudyPackEditError(`The ${field} cannot be empty.`);
  return text;
};

export function applyEdits(pack: StudyPack, edits: StudyPackEdit[]): { pack: StudyPack; summary: Array<{ target: string; id: string; fields: string[]; excluded?: boolean }> } {
  const next = structuredClone(pack);
  const items = index(next);
  const summary: Array<{ target: string; id: string; fields: string[]; excluded?: boolean }> = [];
  for (const edit of edits) {
    // AP-STUDY-03: the mock exam's question count (a setting, not document text: never marked edited or excluded).
    if (edit.target === 'mockExam') {
      if (edit.id !== 'mockExam') throw new StudyPackEditError(`Unknown mockExam "${edit.id}".`);
      const extra = ALL_FIELDS.filter((field) => field !== 'questionCount' && edit[field] !== undefined);
      if (extra.length || edit.excluded !== undefined) throw new StudyPackEditError(`The mock exam has only a questionCount.`);
      const count = edit.questionCount;
      if (count === undefined || !Number.isInteger(count) || count < 1 || count > MOCK_EXAM_MAX) throw new StudyPackEditError(`The mock exam needs 1 to ${MOCK_EXAM_MAX} questions.`);
      next.mockExam.questionCount = count;
      summary.push({ target: 'mockExam', id: 'mockExam', fields: ['questionCount'] });
      continue;
    }
    const found = items.get(`${edit.target}:${edit.id}`);
    if (!found) throw new StudyPackEditError(`Unknown ${edit.target} "${edit.id}".`);
    const given = ALL_FIELDS.filter((field) => edit[field] !== undefined);
    const wrong = given.filter((field) => !FIELDS[edit.target].includes(field));
    if (wrong.length) throw new StudyPackEditError(`A ${edit.target} has no ${wrong.join(', ')}.`);
    if (!given.length && edit.excluded === undefined) throw new StudyPackEditError('An edit must change something.');
    const item = found.item as unknown as Record<string, unknown>;
    const changed: string[] = [];
    const set = (field: string, value: unknown) => {
      if (JSON.stringify(item[field]) === JSON.stringify(value)) return;
      item[field] = value;
      changed.push(field);
    };
    for (const field of given) {
      if (field === 'options') {
        const options = edit.options!.map((option) => clean(option, 'option'));
        if (new Set(options.map(fold)).size !== 4) throw new StudyPackEditError('The four options must be different.');
        set('options', options);
      } else if (field === 'correct') set('correct', edit.correct);
      else set(field, clean(edit[field] as string, field));
    }
    if (changed.length) item.edited = true;
    if (edit.excluded !== undefined && item.excluded !== edit.excluded) item.excluded = edit.excluded;
    summary.push({ target: edit.target, id: edit.id, fields: changed, ...(edit.excluded !== undefined ? { excluded: edit.excluded } : {}) });
  }
  return { pack: next, summary };
}
