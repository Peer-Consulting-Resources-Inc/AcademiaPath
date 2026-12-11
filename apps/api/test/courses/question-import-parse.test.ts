/**
 * AP-QUIZ-02 question import parsers (unit). Aiken plain text: multi-line questions, "A." and "A)" options, ANSWER and
 * RESPUESTA, true/false detection (True/False, Verdadero/Falso), blank lines, CRLF and the per-question errors with line
 * numbers. CSV (the AP-ENROLL-02 reader): comma and semicolon, quotes, types, correct values, points. A Windows-1252
 * file is decoded in the browser by the AP-FIX-02 decoder before it is sent (covered end to end in
 * e2e/question-import.test.ts). Deterministic; no database.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IMPORT_LIMITS, parseAiken, parseQuestionCsv, type ImportedQuestion } from '../../src/quizzes/question-import.js';

const codes = (question: ImportedQuestion) => question.errors.map((error) => error.code);
const correct = (question: ImportedQuestion) => question.options.filter((option) => option.isCorrect).map((option) => option.letter);

describe('Aiken text (AP-QUIZ-02)', () => {
  it('reads questions with "A." and "A)" options, ANSWER and RESPUESTA (any case), multi-line question text and points 1', () => {
    const text = [
      'What does an incident record capture?',
      'Choose the best description.',
      'A. The planned work for a release',
      'B. An unplanned interruption and its impact',
      'C. A supplier contract',
      'ANSWER: B',
      '',
      '¿Qué es un cambio estándar?',
      'A) Un cambio de bajo riesgo preautorizado',
      'B) Un cambio de emergencia',
      'respuesta: a',
    ].join('\n');
    const { questions, fileErrors } = parseAiken(text);
    assert.deepEqual(fileErrors, []);
    assert.equal(questions.length, 2);
    const [first, second] = questions as [ImportedQuestion, ImportedQuestion];
    assert.deepEqual(
      [first.line, first.type, first.prompt, first.points, first.options.map((o) => [o.letter, o.text]), correct(first), first.errors],
      [1, 'single_choice', 'What does an incident record capture?\nChoose the best description.', 1, [['A', 'The planned work for a release'], ['B', 'An unplanned interruption and its impact'], ['C', 'A supplier contract']], ['B'], []],
    );
    assert.deepEqual([second.line, second.type, second.prompt, correct(second), second.errors], [8, 'single_choice', '¿Qué es un cambio estándar?', ['A'], []]);
    assert.deepEqual(first.input, {
      type: 'single_choice',
      prompt: 'What does an incident record capture?\nChoose the best description.',
      points: 1,
      options: [
        { text: 'The planned work for a release', isCorrect: false },
        { text: 'An unplanned interruption and its impact', isCorrect: true },
        { text: 'A supplier contract', isCorrect: false },
      ],
    });
  });

  it('options exactly True/False or Verdadero/Falso (any order and case) become true/false questions', () => {
    const { questions } = parseAiken('Is a service request an incident?\nA. True\nB. False\nANSWER: B\n\nLa capacidad se planifica.\nA) falso\nB) VERDADERO\nRESPUESTA: B\n\nPick one\nA. True\nB. Maybe\nANSWER: A');
    assert.deepEqual(
      questions.map((q) => [q.type, q.input && 'correctAnswer' in q.input ? q.input.correctAnswer : null, correct(q)]),
      [
        ['true_false', false, ['B']],
        ['true_false', true, ['B']],
        ['single_choice', null, ['A']],
      ],
    );
  });

  it('reports a missing ANSWER, an answer letter with no option, too few and too many options, with line numbers', () => {
    const elevenOptions = Array.from({ length: 11 }, (_, i) => `${'ABCDEFGHIJK'[i]}. Option ${i + 1}`).join('\n');
    const text = [
      'No answer here', // 1
      'A. One',
      'B. Two',
      '', // 4
      'Answer points nowhere', // 5
      'A. One',
      'B. Two',
      'ANSWER: D', // 8
      '',
      'Only one option', // 10
      'A. Lonely',
      'ANSWER: A',
      '',
      'Too many', // 14
      elevenOptions,
      'ANSWER: A',
      '',
      'Good one', // 28
      'A. Yes',
      'B. No',
      'ANSWER: A',
    ].join('\n');
    const { questions } = parseAiken(text);
    assert.deepEqual(
      questions.map((q) => [q.line, codes(q), q.errors.map((e) => e.line)]),
      [
        [1, ['MISSING_ANSWER'], [3]],
        [5, ['ANSWER_NOT_AN_OPTION'], [8]],
        [10, ['TOO_FEW_OPTIONS'], [11]],
        [14, ['TOO_MANY_OPTIONS'], [25]],
        [28, [], []],
      ],
    );
    assert.ok(questions.slice(0, 4).every((q) => q.input === null), 'no question with an error can be imported');
  });

  it('handles blank lines (several, with spaces, leading and trailing), CRLF and a missing blank line after ANSWER', () => {
    const text = '\r\n\r\n  \r\nFirst?\r\nA. Yes\r\nB. No\r\nANSWER: A\r\nSecond?\r\nA) Up\r\nB) Down\r\nANSWER: B\r\n   \r\n\r\n\r\nThird?\r\nA. One\r\nB. Two\r\nANSWER: A\r\n\r\n';
    const { questions, fileErrors } = parseAiken(text);
    assert.deepEqual(fileErrors, []);
    assert.deepEqual(
      questions.map((q) => [q.line, q.prompt, correct(q), q.errors]),
      [
        [4, 'First?', ['A'], []],
        [8, 'Second?', ['B'], []],
        [15, 'Third?', ['A'], []],
      ],
    );
  });

  it('reports out-of-order option letters, text after the options, options without a question and over-long text', () => {
    const text = [
      'Skips a letter', // 1
      'A. One',
      'C. Three',
      'ANSWER: A',
      '',
      'Text after options', // 6
      'A. One',
      'B. Two',
      'this line is not an option',
      'ANSWER: A',
      '',
      'A. No question', // 12
      'B. Above',
      'ANSWER: A',
      '',
      `${'x'.repeat(IMPORT_LIMITS.prompt + 1)}`, // 16
      'A. One',
      `B. ${'y'.repeat(IMPORT_LIMITS.optionText + 1)}`,
      'ANSWER: A',
    ].join('\n');
    assert.deepEqual(
      parseAiken(text).questions.map((q) => [q.line, codes(q), q.errors.map((e) => e.line)]),
      [
        [1, ['OPTION_ORDER'], [3]],
        [6, ['UNEXPECTED_LINE'], [9]],
        [12, ['PROMPT_MISSING'], [12]],
        [16, ['PROMPT_TOO_LONG', 'OPTION_TOO_LONG'], [16, 18]],
      ],
    );
  });

  it('keeps Spanish accents from a Windows-1252 file (read as Windows-1252, as the AP-FIX-02 decoder does)', () => {
    const text = '¿Qué es la planificación de la capacidad?\r\nA. Gestión de la demanda futura\r\nB. Una reunión técnica\r\nRESPUESTA: A\r\n';
    const bytes = Buffer.from(text, 'latin1');
    assert.throws(() => new TextDecoder('utf-8', { fatal: true }).decode(bytes), 'not valid UTF-8');
    const [question] = parseAiken(new TextDecoder('windows-1252').decode(bytes)).questions;
    assert.deepEqual([question!.prompt, question!.options[0]!.text, question!.errors], ['¿Qué es la planificación de la capacidad?', 'Gestión de la demanda futura', []]);
  });

  it('long lines with Unicode line separators are parsed in linear time (no catastrophic backtracking)', () => {
    const spaces = ' '.repeat(60_000);
    const text = [`Q?`, `A.${spaces}a\u2028b`, `B.${spaces}c`, `ANSWER:${spaces}x\u2028y`].join('\n');
    const started = performance.now();
    const [question] = parseAiken(text).questions;
    assert.ok(performance.now() - started < 1000, 'parsed in well under a second');
    assert.deepEqual([question!.options.length, question!.errors.map((e) => e.code)], [2, ['INVALID_ANSWER']]);
  });

  it('an empty file or one with no question is a file error', () => {
    assert.deepEqual(parseAiken('').fileErrors.map((e) => e.code), ['NO_QUESTIONS']);
    assert.deepEqual(parseAiken('\n\n  \n').fileErrors.map((e) => e.code), ['NO_QUESTIONS']);
  });
});

describe('question CSV (AP-QUIZ-02)', () => {
  it('reads comma and semicolon files with quotes: single, multiple and true/false questions with points', () => {
    const comma = [
      'type,question,option_a,option_b,option_c,correct,points',
      'single_choice,"What is a ""service""?",A means to deliver value,A server,,A,2',
      'multiple_choice,Which are practices?,Incident management,Lunch,Change enablement,"A,C",',
      'true_false,A change can be standard.,,,,true,3',
    ].join('\r\n');
    const semicolon = [
      'type;question;option_a;option_b;correct',
      'single_choice;"¿Qué es; exactamente, un incidente?";Una interrupción;Un plan;A',
      'true_false;La CMDB guarda elementos de configuración.;;;verdadero',
      'TRUE_FALSE;El SLA es opcional.;;;Falso',
    ].join('\n');
    const a = parseQuestionCsv(comma);
    assert.deepEqual(a.fileErrors, []);
    assert.deepEqual(
      a.questions.map((q) => [q.line, q.type, q.prompt, q.points, correct(q), q.errors]),
      [
        [2, 'single_choice', 'What is a "service"?', 2, ['A'], []],
        [3, 'multiple_choice', 'Which are practices?', 1, ['A', 'C'], []],
        [4, 'true_false', 'A change can be standard.', 3, ['A'], []],
      ],
    );
    assert.deepEqual(a.questions[2]!.input, { type: 'true_false', prompt: 'A change can be standard.', points: 3, correctAnswer: true });
    const b = parseQuestionCsv(semicolon);
    assert.deepEqual(
      b.questions.map((q) => [q.type, q.prompt, q.input && 'correctAnswer' in q.input ? q.input.correctAnswer : correct(q), q.errors]),
      [
        ['single_choice', '¿Qué es; exactamente, un incidente?', ['A'], []],
        ['true_false', 'La CMDB guarda elementos de configuración.', true, []],
        ['true_false', 'El SLA es opcional.', false, []],
      ],
    );
  });

  it('reports a bad type, a bad correct value, a letter with no option, too few options and bad points, per row', () => {
    const csv = [
      'type;question;option_a;option_b;option_c;correct;points',
      'essay;Write about ITIL;;;;A;1', // 2
      'single_choice;Pick one;Yes;No;;Z;1', // 3
      'single_choice;Pick one;Yes;No;;C;1', // 4
      'single_choice;Pick two;Yes;No;Maybe;A,B;1', // 5
      'multiple_choice;Only one option;Yes;;;A;1', // 6
      'true_false;Is it?;;;;sometimes;1', // 7
      'single_choice;Points;Yes;No;;A;0', // 8
      'single_choice;;Yes;No;;A;1', // 9
      'single_choice;Fine;Yes;No;;B;100', // 10
    ].join('\n');
    const { questions, fileErrors } = parseQuestionCsv(csv);
    assert.deepEqual(fileErrors, []);
    assert.deepEqual(
      questions.map((q) => [q.line, codes(q)]),
      [
        [2, ['INVALID_TYPE']],
        [3, ['INVALID_CORRECT']],
        [4, ['ANSWER_NOT_AN_OPTION']],
        [5, ['INVALID_CORRECT']],
        [6, ['TOO_FEW_OPTIONS']],
        [7, ['INVALID_CORRECT']],
        [8, ['INVALID_POINTS']],
        [9, ['PROMPT_MISSING']],
        [10, []],
      ],
    );
    assert.deepEqual(questions[1]!.errors[0], { line: 3, code: 'INVALID_CORRECT', field: 'correct' });
  });

  it('the header is required and checked: missing columns, unknown or repeated columns (there is no feedback field)', () => {
    assert.deepEqual(parseQuestionCsv('question,option_a,option_b,correct\nQ,a,b,A').fileErrors.map((e) => e.code), ['HEADER_INVALID']);
    const feedback = parseQuestionCsv('type,question,option_a,option_b,correct,feedback\nsingle_choice,Q,a,b,A,Well done');
    assert.deepEqual(feedback.fileErrors, [{ line: 1, code: 'UNKNOWN_COLUMN', field: 'feedback' }]);
    assert.deepEqual(parseQuestionCsv('type,question,question,correct\n').fileErrors.map((e) => e.code), ['HEADER_INVALID']);
    assert.deepEqual(parseQuestionCsv('type,question,option_a,option_b,correct\n').fileErrors.map((e) => e.code), ['NO_QUESTIONS']);
  });
});
