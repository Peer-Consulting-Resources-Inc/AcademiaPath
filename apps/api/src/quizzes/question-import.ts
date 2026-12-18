/**
 * AP-QUIZ-02: quiz questions from Aiken plain text or CSV. Parsing only (no database): every question comes back with
 * its options, its correct answer and its errors (each with the line it is on), plus the QuestionInput that the
 * existing "add a question" rules (buildQuestion) store when the question has no error. The text arrives already
 * decoded (the browser reads files as UTF-8, or Windows-1252 when they are not valid UTF-8; AP-FIX-02).
 *
 * Aiken: question text (one or more lines) until the first option; options "A." or "A)" in order; then "ANSWER: B" (or
 * "RESPUESTA: B", any case). Questions are separated by blank lines (a new question may also start right after an
 * ANSWER line). Two options that are exactly True/False or Verdadero/Falso make a true/false question; otherwise a
 * single-answer question. Points: 1 (the question form's default).
 *
 * CSV (comma or semicolon, quoted fields; the AP-ENROLL-02 reader): a header with type, question, option_a … option_f,
 * correct and, optionally, points. type: single_choice, multiple_choice or true_false. correct: one letter (several,
 * separated by commas, for multiple_choice), or true/false/verdadero/falso. Questions have no feedback field, so a
 * feedback column (or any other) is reported, not silently dropped.
 */
import type { QuizQuestionType } from '../db/schema/index.js';
import { readCsv } from '../users/bulk-onboarding.js';
import { QUIZ_LIMITS, type QuestionInput } from './model.js';

export const IMPORT_LIMITS = {
  /** Questions in one file (a quiz holds QUIZ_LIMITS.questions in all). */
  questions: 200,
  /** UTF-8 bytes of one file's text. */
  bytes: 1024 * 1024,
  prompt: QUIZ_LIMITS.prompt,
  optionText: QUIZ_LIMITS.optionText,
  minOptions: QUIZ_LIMITS.minOptions,
  maxOptions: QUIZ_LIMITS.maxOptions,
  points: QUIZ_LIMITS.points,
  /** The question form's default. */
  defaultPoints: 1,
  /** CSV option columns option_a … option_f. */
  csvOptions: 6,
} as const;

export const QUESTION_ERROR_CODES = [
  'MISSING_ANSWER',
  'INVALID_ANSWER',
  'ANSWER_NOT_AN_OPTION',
  'TOO_FEW_OPTIONS',
  'TOO_MANY_OPTIONS',
  'OPTION_ORDER',
  'UNEXPECTED_LINE',
  'PROMPT_MISSING',
  'PROMPT_TOO_LONG',
  'OPTION_TOO_LONG',
  'INVALID_TYPE',
  'INVALID_CORRECT',
  'INVALID_POINTS',
  // AP-STUDY-07B: only from study pack imports (a study pack question has four options and one correct answer).
  'NEEDS_FOUR_OPTIONS',
  'NEEDS_ONE_ANSWER',
] as const;
export const FILE_ERROR_CODES = ['NO_QUESTIONS', 'HEADER_INVALID', 'UNKNOWN_COLUMN'] as const;
export type QuestionErrorCode = (typeof QUESTION_ERROR_CODES)[number];
export type FileErrorCode = (typeof FILE_ERROR_CODES)[number];
export type ImportError<C extends string = QuestionErrorCode> = { line: number; code: C; field?: string };

export type ImportedOption = { letter: string; text: string; isCorrect: boolean };
export type ImportedQuestion = {
  /** First line of the question (Aiken) or its CSV record. */
  line: number;
  type: QuizQuestionType | null;
  prompt: string;
  points: number;
  options: ImportedOption[];
  errors: ImportError[];
  /** What is stored (through buildQuestion), or null while the question has an error. */
  input: QuestionInput | null;
};
export type ParsedQuestions = { questions: ImportedQuestion[]; fileErrors: Array<ImportError<FileErrorCode>> };

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const TRUE_WORDS = new Set(['true', 'verdadero']);
const FALSE_WORDS = new Set(['false', 'falso']);

/** Two options that are exactly True/False or Verdadero/Falso (any order and case). */
function trueFalseOf(options: Array<{ text: string }>): boolean {
  if (options.length !== 2) return false;
  const words = options.map((option) => option.text.trim().toLowerCase()).sort();
  return (words[0] === 'false' && words[1] === 'true') || (words[0] === 'falso' && words[1] === 'verdadero');
}

const byLine = (errors: ImportError[]) => errors.map((error, index) => ({ error, index })).sort((a, b) => a.error.line - b.error.line || a.index - b.index).map(({ error }) => error);

/** The stored form of a question without errors. */
function inputOf(type: QuizQuestionType, prompt: string, points: number, options: ImportedOption[]): QuestionInput {
  if (type === 'true_false') {
    const correct = options.find((option) => option.isCorrect)!;
    return { type, prompt, points, correctAnswer: TRUE_WORDS.has(correct.text.trim().toLowerCase()) };
  }
  return { type, prompt, points, options: options.map((option) => ({ text: option.text, isCorrect: option.isCorrect })) };
}

// ------------------------------------------------------------------------------------------------ Aiken

// Matched against trimmed lines. `s` (dotAll) lets `.` match U+2028/U+2029 too, so a long line can never backtrack
// quadratically (each pattern matches on its first try or fails at a fixed point).
const AIKEN_OPTION = /^([A-Z])[.)]\s+(.+)$/s;
const AIKEN_ANSWER = /^(?:ANSWER|RESPUESTA)\s*:\s*(.*)$/is;

type Block = {
  start: number;
  prompt: Array<{ text: string; line: number }>;
  options: Array<{ letter: string; text: string; line: number }>;
  answer: { value: string; line: number } | null;
  unexpected: number | null;
  last: number;
};

function aikenQuestion(block: Block): ImportedQuestion {
  const errors: ImportError[] = [];
  const prompt = block.prompt.map((line) => line.text).join('\n');
  if (!prompt) errors.push({ line: block.start, code: 'PROMPT_MISSING' });
  else if (prompt.length > IMPORT_LIMITS.prompt) errors.push({ line: block.prompt[0]!.line, code: 'PROMPT_TOO_LONG' });
  const outOfOrder = block.options.find((option, index) => option.letter !== LETTERS[index]);
  if (outOfOrder) errors.push({ line: outOfOrder.line, code: 'OPTION_ORDER' });
  if (block.unexpected !== null) errors.push({ line: block.unexpected, code: 'UNEXPECTED_LINE' });
  if (block.options.length > IMPORT_LIMITS.maxOptions) errors.push({ line: block.options[IMPORT_LIMITS.maxOptions]!.line, code: 'TOO_MANY_OPTIONS' });
  if (block.options.length < IMPORT_LIMITS.minOptions) {
    errors.push({ line: block.options.at(-1)?.line ?? block.answer?.line ?? block.start, code: 'TOO_FEW_OPTIONS' });
  }
  const tooLong = block.options.find((option) => option.text.length > IMPORT_LIMITS.optionText);
  if (tooLong) errors.push({ line: tooLong.line, code: 'OPTION_TOO_LONG' });
  let answer: string | null = null;
  if (!block.answer) errors.push({ line: block.last, code: 'MISSING_ANSWER' });
  else if (!/^[A-Z]$/i.test(block.answer.value)) errors.push({ line: block.answer.line, code: 'INVALID_ANSWER' });
  else {
    answer = block.answer.value.toUpperCase();
    if (!block.options.some((option) => option.letter === answer)) errors.push({ line: block.answer.line, code: 'ANSWER_NOT_AN_OPTION' });
  }
  const options = block.options.map(({ letter, text }) => ({ letter, text, isCorrect: letter === answer }));
  const type: QuizQuestionType = trueFalseOf(options) ? 'true_false' : 'single_choice';
  const sorted = byLine(errors);
  return { line: block.start, type, prompt, points: IMPORT_LIMITS.defaultPoints, options, errors: sorted, input: sorted.length ? null : inputOf(type, prompt, IMPORT_LIMITS.defaultPoints, options) };
}

export function parseAiken(text: string): ParsedQuestions {
  const lines = text.replace(/^﻿/, '').split(/\r\n|\r|\n/);
  const questions: ImportedQuestion[] = [];
  let block: Block | null = null;
  const finish = () => {
    if (block) questions.push(aikenQuestion(block));
    block = null;
  };
  lines.forEach((raw, index) => {
    const line = index + 1;
    const trimmed = raw.trim();
    if (!trimmed) {
      finish();
      return;
    }
    const current: Block = block ?? { start: line, prompt: [], options: [], answer: null, unexpected: null, last: line };
    block = current;
    current.last = line;
    const answer = AIKEN_ANSWER.exec(trimmed);
    if (answer) {
      current.answer = { value: answer[1]!.trim(), line };
      finish(); // a new question may start on the next line
      return;
    }
    const option = AIKEN_OPTION.exec(trimmed);
    if (option) current.options.push({ letter: option[1]!, text: option[2]!.trim(), line });
    else if (!current.options.length) current.prompt.push({ text: trimmed, line });
    else current.unexpected ??= line;
  });
  finish();
  return { questions, fileErrors: questions.length ? [] : [{ line: 1, code: 'NO_QUESTIONS' }] };
}

// ------------------------------------------------------------------------------------------------ CSV

const OPTION_COLUMNS = Array.from({ length: IMPORT_LIMITS.csvOptions }, (_, i) => `option_${LETTERS[i]!.toLowerCase()}`);
const CSV_COLUMNS = new Set(['type', 'question', ...OPTION_COLUMNS, 'correct', 'points']);
const CSV_REQUIRED = ['type', 'question', 'correct'];
const CSV_TYPES = new Set<QuizQuestionType>(['single_choice', 'multiple_choice', 'true_false']);
const normalizeHeader = (cell: string) => cell.trim().toLowerCase().replace(/[\s-]+/g, '_');

export function parseQuestionCsv(text: string): ParsedQuestions {
  const { records } = readCsv(text);
  const [header, ...rows] = records;
  if (!header) return { questions: [], fileErrors: [{ line: 1, code: 'NO_QUESTIONS' }] };
  const columns = header.fields.map(normalizeHeader);
  const unknown = columns.find((column) => !CSV_COLUMNS.has(column));
  if (unknown !== undefined) return { questions: [], fileErrors: [{ line: header.line, code: 'UNKNOWN_COLUMN', field: unknown }] };
  const repeated = columns.find((column, index) => columns.indexOf(column) !== index);
  if (repeated) return { questions: [], fileErrors: [{ line: header.line, code: 'HEADER_INVALID', field: repeated }] };
  const missing = CSV_REQUIRED.find((column) => !columns.includes(column));
  if (missing) return { questions: [], fileErrors: [{ line: header.line, code: 'HEADER_INVALID', field: missing }] };
  if (!rows.length) return { questions: [], fileErrors: [{ line: header.line + 1, code: 'NO_QUESTIONS' }] };

  const questions = rows.map(({ line, fields }) => {
    const get = (column: string) => {
      const index = columns.indexOf(column);
      return index >= 0 ? (fields[index] ?? '').trim() : '';
    };
    const errors: ImportError[] = [];
    const typeText = get('type').toLowerCase();
    const type = CSV_TYPES.has(typeText as QuizQuestionType) ? (typeText as QuizQuestionType) : null;
    if (!type) errors.push({ line, code: 'INVALID_TYPE', field: 'type' });
    const prompt = get('question');
    if (!prompt) errors.push({ line, code: 'PROMPT_MISSING', field: 'question' });
    else if (prompt.length > IMPORT_LIMITS.prompt) errors.push({ line, code: 'PROMPT_TOO_LONG', field: 'question' });
    const pointsText = get('points');
    const points = pointsText === '' ? IMPORT_LIMITS.defaultPoints : Number(pointsText);
    if (!/^\d*$/.test(pointsText) || !Number.isInteger(points) || points < 1 || points > IMPORT_LIMITS.points) errors.push({ line, code: 'INVALID_POINTS', field: 'points' });
    const correctText = get('correct');
    let options: ImportedOption[] = [];
    if (type === 'true_false') {
      const value = correctText.toLowerCase();
      if (TRUE_WORDS.has(value) || FALSE_WORDS.has(value)) {
        const isTrue = TRUE_WORDS.has(value);
        options = [
          { letter: 'A', text: 'True', isCorrect: isTrue },
          { letter: 'B', text: 'False', isCorrect: !isTrue },
        ];
      } else errors.push({ line, code: 'INVALID_CORRECT', field: 'correct' });
    } else if (type) {
      const present = OPTION_COLUMNS.map((column, i) => ({ letter: LETTERS[i]!, text: get(column) })).filter((option) => option.text !== '');
      const tooLong = present.find((option) => option.text.length > IMPORT_LIMITS.optionText);
      if (tooLong) errors.push({ line, code: 'OPTION_TOO_LONG', field: `option_${tooLong.letter.toLowerCase()}` });
      if (present.length < IMPORT_LIMITS.minOptions) errors.push({ line, code: 'TOO_FEW_OPTIONS', field: 'option_a' });
      const tokens = correctText.toUpperCase().split(/[\s,;|/]+/).filter(Boolean);
      const letters = [...new Set(tokens)];
      const wellFormed = tokens.length > 0 && tokens.every((token) => /^[A-F]$/.test(token)) && (type === 'multiple_choice' || letters.length === 1);
      if (!wellFormed) errors.push({ line, code: 'INVALID_CORRECT', field: 'correct' });
      else if (!letters.every((letter) => present.some((option) => option.letter === letter))) errors.push({ line, code: 'ANSWER_NOT_AN_OPTION', field: 'correct' });
      options = present.map((option) => ({ ...option, isCorrect: wellFormed && letters.includes(option.letter) }));
    }
    const valid = !errors.length && type !== null;
    return { line, type, prompt, points: Number.isInteger(points) ? points : IMPORT_LIMITS.defaultPoints, options, errors, input: valid ? inputOf(type, prompt, points, options) : null };
  });
  return { questions, fileErrors: [] };
}
