/** AP-QUIZ-02: importing quiz questions from Aiken text or CSV (question bank, staff only). */
const AIKEN_EXAMPLE_EN = `What does an incident record capture?
A. The planned work for a release
B. An unplanned interruption and its impact
C. A supplier contract
ANSWER: B

A standard change is pre-authorized.
A. True
B. False
ANSWER: A`;

const CSV_EXAMPLE_EN = `type,question,option_a,option_b,option_c,correct,points
single_choice,Which practice restores service?,Incident management,Change enablement,,A,1
multiple_choice,Which are practices?,Incident management,Lunch,Problem management,"A,C",2
true_false,A standard change is pre-authorized.,,,,true,1`;

const AIKEN_EXAMPLE_ES = `¿Qué registra un incidente?
A) El trabajo planificado de una versión
B) Una interrupción no planificada y su impacto
C) Un contrato con un proveedor
RESPUESTA: B

Un cambio estándar está preautorizado.
A) Verdadero
B) Falso
RESPUESTA: A`;

const CSV_EXAMPLE_ES = `type;question;option_a;option_b;option_c;correct;points
single_choice;¿Qué práctica restablece el servicio?;Gestión de incidentes;Habilitación del cambio;;A;1
multiple_choice;¿Cuáles son prácticas?;Gestión de incidentes;Almuerzo;Gestión de problemas;A,C;2
true_false;Un cambio estándar está preautorizado.;;;;verdadero;1`;

type Code =
  | 'MISSING_ANSWER'
  | 'INVALID_ANSWER'
  | 'ANSWER_NOT_AN_OPTION'
  | 'TOO_FEW_OPTIONS'
  | 'TOO_MANY_OPTIONS'
  | 'OPTION_ORDER'
  | 'UNEXPECTED_LINE'
  | 'PROMPT_MISSING'
  | 'PROMPT_TOO_LONG'
  | 'OPTION_TOO_LONG'
  | 'INVALID_TYPE'
  | 'INVALID_CORRECT'
  | 'INVALID_POINTS'
  | 'NEEDS_FOUR_OPTIONS'
  | 'NEEDS_ONE_ANSWER'
  | 'NO_QUESTIONS'
  | 'HEADER_INVALID'
  | 'UNKNOWN_COLUMN';

const en = {
  heading: 'Import questions from text or CSV',
  hint: 'Paste questions in Aiken text or CSV, or choose a .txt or .csv file (up to 1 MB and 200 questions). Check the preview, then import: the questions are added to this quiz’s draft and reach students only after the quiz is approved.',
  format: 'Format',
  formats: { aiken: 'Aiken text', csv: 'CSV' } as Record<'aiken' | 'csv', string>,
  file: 'Text or CSV file (optional)',
  fileHint: 'A .txt or .csv file of up to 1 MB. Its text appears below so you can check it.',
  text: 'Questions',
  textHint: 'Aiken: one question per block, separated by blank lines. CSV: a header row, then one question per row.',
  help: 'Format help and examples',
  aikenHelp: 'Aiken text: the question (one or more lines), then 2 to 10 options “A.” or “A)”, then “ANSWER: B”. Options exactly True and False make a true/false question. Every question is worth 1 point.',
  csvHelp: 'CSV (comma or semicolon): columns type (single_choice, multiple_choice or true_false), question, option_a to option_f, correct (a letter, several letters separated by commas for multiple_choice, or true/false) and, optionally, points (1–100, default 1). There is no feedback column.',
  aikenExample: AIKEN_EXAMPLE_EN,
  csvExample: CSV_EXAMPLE_EN,
  exampleLabel: (format: string) => `${format} example`,
  preview: 'Preview',
  previewing: 'Reading…',
  apply: (n: number) => (n === 1 ? 'Import 1 question' : `Import ${n} questions`),
  applying: 'Importing…',
  summary: (total: number, valid: number, withErrors: number) =>
    `${total} ${total === 1 ? 'question' : 'questions'} read · ${valid} ready · ${withErrors} with errors`,
  readAsWindows1252: 'This file is not UTF-8, so it was read as Windows-1252 (the usual Excel encoding). Check that accented letters look right.',
  fixErrors: 'Fix every error in the file and preview it again. Nothing is imported while the file has errors.',
  overLimit: (existing: number, adding: number, limit: number) =>
    `This quiz has ${existing} questions; ${adding} more would exceed the limit of ${limit}.`,
  stale: 'The text changed since the preview. Preview it again before importing.',
  tooLarge: 'The file is larger than 1 MB. Split it into smaller files.',
  applied: (n: number) => (n === 1 ? '1 question added to this quiz’s draft. Submit the quiz for review so students can see it.' : `${n} questions added to this quiz’s draft. Submit the quiz for review so students can see them.`),
  questionLine: (line: number) => `Line ${line}`,
  points: (n: number) => (n === 1 ? '1 point' : `${n} points`),
  correctSr: '(correct answer)',
  noType: 'Unknown type',
  fileErrors: 'Problems with the file',
  errorAt: (line: number, message: string, field?: string) => `Line ${line}${field ? ` (${field})` : ''}: ${message}`,
  codes: {
    MISSING_ANSWER: 'No ANSWER line after the options.',
    INVALID_ANSWER: 'The ANSWER line needs one option letter, such as “ANSWER: B”.',
    ANSWER_NOT_AN_OPTION: 'The answer is a letter with no option.',
    TOO_FEW_OPTIONS: 'A question needs at least 2 options.',
    TOO_MANY_OPTIONS: 'A question can have at most 10 options.',
    OPTION_ORDER: 'Options must be lettered in order: A, B, C…',
    UNEXPECTED_LINE: 'This line is not an option or an ANSWER line. Separate questions with a blank line.',
    PROMPT_MISSING: 'The question text is missing.',
    PROMPT_TOO_LONG: 'The question text is longer than 2000 characters.',
    OPTION_TOO_LONG: 'An option is longer than 500 characters.',
    INVALID_TYPE: 'The type must be single_choice, multiple_choice or true_false.',
    INVALID_CORRECT: 'The correct value is not valid for this type (one letter; letters separated by commas for multiple_choice; true or false).',
    INVALID_POINTS: 'Points must be a whole number from 1 to 100.',
    NEEDS_FOUR_OPTIONS: 'A study pack question needs exactly four different options (true/false questions cannot be used).',
    NEEDS_ONE_ANSWER: 'A study pack question has exactly one correct answer.',
    NO_QUESTIONS: 'No questions were found.',
    HEADER_INVALID: 'The header row needs the columns type, question and correct, each once.',
    UNKNOWN_COLUMN: 'Unknown column. Questions have no feedback field; use type, question, option_a to option_f, correct and points.',
  } as Record<Code, string>,
};

export type QuestionImportMessages = typeof en;

const es: QuestionImportMessages = {
  heading: 'Importar preguntas desde texto o CSV',
  hint: 'Pega preguntas en texto Aiken o CSV, o elige un archivo .txt o .csv (hasta 1 MB y 200 preguntas). Revisa la vista previa y luego importa: las preguntas se agregan al borrador de este cuestionario y llegan a los estudiantes solo cuando se aprueba.',
  format: 'Formato',
  formats: { aiken: 'Texto Aiken', csv: 'CSV' },
  file: 'Archivo de texto o CSV (opcional)',
  fileHint: 'Un archivo .txt o .csv de hasta 1 MB. Su texto aparece abajo para que lo revises.',
  text: 'Preguntas',
  textHint: 'Aiken: una pregunta por bloque, separadas por líneas en blanco. CSV: una fila de encabezado y luego una pregunta por fila.',
  help: 'Ayuda del formato y ejemplos',
  aikenHelp: 'Texto Aiken: la pregunta (una o más líneas), luego de 2 a 10 opciones «A.» o «A)» y después «RESPUESTA: B» (o «ANSWER: B»). Las opciones exactamente Verdadero y Falso forman una pregunta de verdadero o falso. Cada pregunta vale 1 punto.',
  csvHelp: 'CSV (coma o punto y coma): columnas type (single_choice, multiple_choice o true_false), question, option_a a option_f, correct (una letra, varias letras separadas por comas para multiple_choice, o verdadero/falso) y, opcionalmente, points (1–100, por defecto 1). No hay columna de retroalimentación.',
  aikenExample: AIKEN_EXAMPLE_ES,
  csvExample: CSV_EXAMPLE_ES,
  exampleLabel: (format: string) => `Ejemplo de ${format}`,
  preview: 'Vista previa',
  previewing: 'Leyendo…',
  apply: (n: number) => (n === 1 ? 'Importar 1 pregunta' : `Importar ${n} preguntas`),
  applying: 'Importando…',
  summary: (total: number, valid: number, withErrors: number) =>
    `${total} ${total === 1 ? 'pregunta leída' : 'preguntas leídas'} · ${valid} ${valid === 1 ? 'lista' : 'listas'} · ${withErrors} con errores`,
  readAsWindows1252: 'Este archivo no está en UTF-8, así que se leyó como Windows-1252 (la codificación habitual de Excel). Comprueba que las tildes se vean bien.',
  fixErrors: 'Corrige todos los errores del archivo y vuelve a ver la vista previa. No se importa nada mientras el archivo tenga errores.',
  overLimit: (existing: number, adding: number, limit: number) =>
    `Este cuestionario tiene ${existing} preguntas; ${adding} más superarían el límite de ${limit}.`,
  stale: 'El texto cambió desde la vista previa. Vuelve a verla antes de importar.',
  tooLarge: 'El archivo supera 1 MB. Divídelo en archivos más pequeños.',
  applied: (n: number) => (n === 1 ? 'Se agregó 1 pregunta al borrador de este cuestionario. Envía el cuestionario a revisión para que los estudiantes la vean.' : `Se agregaron ${n} preguntas al borrador de este cuestionario. Envía el cuestionario a revisión para que los estudiantes las vean.`),
  questionLine: (line: number) => `Línea ${line}`,
  points: (n: number) => (n === 1 ? '1 punto' : `${n} puntos`),
  correctSr: '(respuesta correcta)',
  noType: 'Tipo desconocido',
  fileErrors: 'Problemas del archivo',
  errorAt: (line: number, message: string, field?: string) => `Línea ${line}${field ? ` (${field})` : ''}: ${message}`,
  codes: {
    MISSING_ANSWER: 'Falta la línea RESPUESTA después de las opciones.',
    INVALID_ANSWER: 'La línea RESPUESTA necesita una letra de opción, como «RESPUESTA: B».',
    ANSWER_NOT_AN_OPTION: 'La respuesta es una letra sin opción.',
    TOO_FEW_OPTIONS: 'Una pregunta necesita al menos 2 opciones.',
    TOO_MANY_OPTIONS: 'Una pregunta puede tener como máximo 10 opciones.',
    OPTION_ORDER: 'Las opciones deben ir en orden: A, B, C…',
    UNEXPECTED_LINE: 'Esta línea no es una opción ni una línea RESPUESTA. Separa las preguntas con una línea en blanco.',
    PROMPT_MISSING: 'Falta el texto de la pregunta.',
    PROMPT_TOO_LONG: 'El texto de la pregunta tiene más de 2000 caracteres.',
    OPTION_TOO_LONG: 'Una opción tiene más de 500 caracteres.',
    INVALID_TYPE: 'El tipo debe ser single_choice, multiple_choice o true_false.',
    INVALID_CORRECT: 'El valor de correct no es válido para este tipo (una letra; letras separadas por comas para multiple_choice; verdadero o falso).',
    INVALID_POINTS: 'Los puntos deben ser un número entero del 1 al 100.',
    NEEDS_FOUR_OPTIONS: 'Una pregunta del paquete de estudio necesita exactamente cuatro opciones distintas (no se pueden usar preguntas de verdadero o falso).',
    NEEDS_ONE_ANSWER: 'Una pregunta del paquete de estudio tiene exactamente una respuesta correcta.',
    NO_QUESTIONS: 'No se encontraron preguntas.',
    HEADER_INVALID: 'La fila de encabezado necesita las columnas type, question y correct, una vez cada una.',
    UNKNOWN_COLUMN: 'Columna desconocida. Las preguntas no tienen campo de retroalimentación; usa type, question, option_a a option_f, correct y points.',
  },
};

export const questionImport = { en, es };
