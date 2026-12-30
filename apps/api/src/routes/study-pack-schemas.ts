// JSON schemas mirroring the study pack endpoints in packages/contract/openapi.yaml (AP-STUDY-01). The student views are
// strict (`additionalProperties: false` everywhere), so the correct option and the explanations can never be serialized
// to a student even if a handler passed them along.

import { nullableDocumentReadingSchema } from './document-schemas.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const dateTime = { type: 'string', format: 'date-time' } as const;
const nullable = <T extends object>(schema: T) => ({ anyOf: [schema, { type: 'null' }] }) as const;
const strict = <R extends readonly string[], P extends Record<string, unknown>>(required: R, properties: P) =>
  ({ type: 'object', required, additionalProperties: false, properties }) as const;

const source = strict(['segmentIndex', 'label', 'page'], { segmentIndex: { type: 'integer' }, label: { type: 'string' }, page: { type: ['integer', 'null'] } });
const example = strict(['text', 'source'], { text: { type: 'string' }, source });
const textBlock = strict(['id', 'kind', 'text', 'source'], { id: { type: 'string' }, kind: { type: 'string', enum: ['paragraph', 'heading'] }, text: { type: 'string' }, source });
const listBlock = strict(['id', 'kind', 'items', 'source'], { id: { type: 'string' }, kind: { type: 'string', enum: ['bullets', 'steps'] }, items: { type: 'array', items: { type: 'string' } }, source });
const cardsBlock = strict(['id', 'kind', 'items', 'source'], {
  id: { type: 'string' },
  kind: { type: 'string', enum: ['cards', 'comparison'] },
  items: { type: 'array', items: strict(['title', 'text'], { title: { type: 'string' }, text: { type: 'string' } }) },
  source,
});
const tableBlock = strict(['id', 'kind', 'header', 'rows', 'source'], {
  id: { type: 'string' },
  kind: { type: 'string', enum: ['table'] },
  header: { type: 'array', items: { type: 'string' } },
  rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
  source,
});
const readingCard = strict(['id', 'words', 'blocks'], { id: { type: 'string' }, words: { type: 'integer' }, blocks: { type: 'array', items: { anyOf: [textBlock, listBlock, cardsBlock, tableBlock] } } });
// AP-STUDY-07B: `custom` questions and the ids of items the course team added (team-q-N, team-card-N).
const questionKind = { type: 'string', enum: ['term_for_definition', 'definition_for_term', 'cloze', 'custom'] } as const;
const QUESTION_ID = '^(?:m[0-9]{1,2}-q[0-9]{1,3}|team-q-[0-9]{1,5})$';
/** AP-REBUILD-01 C1: a mock exam question of another document of the course carries its pack's id. */
const ATTEMPT_QUESTION_ID = `^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}:)?${QUESTION_ID.slice(1)}`;
const CARD_ID = '^(?:m[0-9]{1,2}-fc[0-9]{1,3}|team-card-[0-9]{1,5})$';
/** A team item may have no page. */
const nullableSource = nullable(source);
const explanation = strict(['term', 'quote', 'source'], { term: { type: ['string', 'null'] }, quote: { type: 'string' }, source: nullableSource });
const fourStrings = { type: 'array', minItems: 4, maxItems: 4, items: { type: 'string' } } as const;
/** AP-REBUILD-01 C1: a section's visual block (steps, a comparison or an example), in the document's own words. */
const visualBase = { id: { type: 'string' }, title: { type: ['string', 'null'] }, source, blockIds: { type: 'array', items: { type: 'string' } } } as const;
const visual = {
  anyOf: [
    strict(['id', 'kind', 'title', 'source', 'blockIds', 'items'], {
      ...visualBase,
      kind: { type: 'string', enum: ['stepper'] },
      items: { type: 'array', items: strict(['title', 'text'], { title: { type: ['string', 'null'] }, text: { type: 'string' } }) },
    }),
    strict(['id', 'kind', 'title', 'source', 'blockIds', 'items'], {
      ...visualBase,
      kind: { type: 'string', enum: ['comparison'] },
      items: {
        type: 'array',
        items: strict(['title', 'text', 'facts'], {
          title: { type: 'string' },
          text: { type: ['string', 'null'] },
          facts: { type: 'array', items: strict(['label', 'value'], { label: { type: 'string' }, value: { type: 'string' } }) },
        }),
      },
    }),
    strict(['id', 'kind', 'title', 'source', 'blockIds', 'paragraphs'], { ...visualBase, kind: { type: 'string', enum: ['example'] }, paragraphs: { type: 'array', items: { type: 'string' } } }),
  ],
} as const;
const statsSchema = {
  type: 'object',
  additionalProperties: true,
} as const;

const revision = strict(
  [
    'id',
    'revision',
    'status',
    'generator',
    'generatorVersion',
    'buildMs',
    'packBytes',
    'failure',
    'restoredPages',
    'createdAt',
    'updatedAt',
    'createdByUserId',
    'submittedAt',
    'submittedByUserId',
    'reviewedAt',
    'reviewedByUserId',
    'reviewComment',
    'stats',
    'weakTermIds',
    'pack',
  ],
  {
    id: uuid,
    revision: { type: 'integer' },
    status: { type: 'string', enum: ['draft', 'submitted', 'approved', 'superseded', 'failed'] },
    generator: { type: 'string' },
    generatorVersion: { type: 'string' },
    buildMs: { type: ['integer', 'null'] },
    packBytes: { type: ['integer', 'null'] },
    failure: nullable(strict(['code', 'message'], { code: { type: 'string', enum: ['no_text', 'no_content', 'too_large', 'timeout', 'error', 'not_usable', 'reading_failed'] }, message: { type: 'string' } })),
    restoredPages: { type: 'array', items: { type: 'integer' } },
    createdAt: dateTime,
    updatedAt: dateTime,
    createdByUserId: uuid,
    submittedAt: { type: ['string', 'null'], format: 'date-time' },
    submittedByUserId: { type: ['string', 'null'], format: 'uuid' },
    reviewedAt: { type: ['string', 'null'], format: 'date-time' },
    reviewedByUserId: { type: ['string', 'null'], format: 'uuid' },
    reviewComment: { type: ['string', 'null'] },
    // Staff only, full pack (validated by the builder and the edit endpoint): serialized as stored.
    stats: nullable(statsSchema),
    // AP-REBUILD-01 C1: key terms the student views leave out (editing one shows it).
    weakTermIds: { type: 'array', items: { type: 'string' } },
    pack: nullable({ type: 'object', additionalProperties: true }),
  },
);

export const studyPackStaffViewSchema = strict(['activityId', 'documentId', 'mainStudyDocument', 'reading', 'working', 'live', 'permissions'], {
  activityId: uuid,
  documentId: uuid,
  mainStudyDocument: { type: 'boolean' },
  reading: nullableDocumentReadingSchema,
  working: nullable(revision),
  live: nullable(revision),
  permissions: strict(['edit', 'submit', 'review', 'insights'], { edit: { type: 'boolean' }, submit: { type: 'boolean' }, review: { type: 'boolean' }, insights: { type: 'boolean' } }),
});

export const studyPackBuildSchema = {
  type: ['object', 'null'],
  additionalProperties: false,
  properties: { restoredPages: { type: 'array', maxItems: 500, uniqueItems: true, items: { type: 'integer', minimum: 1, maximum: 100000 } } },
} as const;

const text = (max: number) => ({ type: 'string', minLength: 1, maxLength: max }) as const;
export const studyPackEditSchema = strict(['revision', 'edits'], {
  revision: { type: 'integer', minimum: 1 },
  edits: {
    type: 'array',
    minItems: 1,
    maxItems: 200,
    items: strict(['target', 'id'], {
      target: { type: 'string', enum: ['module', 'section', 'keyPoint', 'term', 'flashcard', 'question', 'mockExam'] },
      id: { type: 'string', maxLength: 40 },
      excluded: { type: 'boolean' },
      title: text(200),
      text: text(1000),
      term: text(120),
      definition: text(600),
      front: text(1000),
      back: text(1000),
      prompt: text(1000),
      options: { type: 'array', minItems: 4, maxItems: 4, items: text(600) },
      correct: { type: 'integer', minimum: 0, maximum: 3 },
      questionCount: { type: 'integer', minimum: 1, maximum: 100 },
      timeLimitMinutes: { type: 'integer', minimum: 5, maximum: 240 },
      passPercent: { type: 'integer', minimum: 1, maximum: 100 },
    }),
  },
});

export const studyPackReviewSchema = strict(['decision'], { decision: { type: 'string', enum: ['approve', 'return'] }, comment: { type: 'string', maxLength: 2000 } });

export const studyPackVersionQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: { version: { type: 'string', enum: ['approved', 'working'], default: 'approved' } },
} as const;

export const studyPackModuleParamsSchema = strict(['id', 'activityId', 'moduleId'], { id: uuid, activityId: uuid, moduleId: { type: 'string', pattern: '^m[0-9]{1,2}$' } });
export const studyPackQuestionParamsSchema = strict(['id', 'activityId', 'questionId'], { id: uuid, activityId: uuid, questionId: { type: 'string', pattern: QUESTION_ID } });

const studentItem = strict(['id', 'text', 'source', 'edited'], { id: { type: 'string' }, text: { type: 'string' }, source, edited: { type: 'boolean' } });
const studentQuestion = strict(['id', 'kind', 'prompt', 'options', 'sectionId', 'edited', 'team'], { id: { type: 'string' }, kind: questionKind, prompt: { type: 'string' }, options: fourStrings, sectionId: { type: 'string' }, edited: { type: 'boolean' }, team: { type: 'boolean' } });

export const studyPackOutlineSchema = strict(['activityId', 'version', 'revision', 'generator', 'generatorVersion', 'language', 'modules', 'mockExam'], {
  activityId: uuid,
  version: { type: 'string', enum: ['approved', 'working'] },
  revision: { type: 'integer' },
  generator: { type: 'string' },
  generatorVersion: { type: 'string' },
  language: { type: 'string', enum: ['en', 'es'] },
  modules: {
    type: 'array',
    items: strict(['id', 'number', 'title', 'readingMinutes', 'edited', 'sections', 'keyTermCount', 'flashcardCount', 'questionCount', 'practiceQuestionCount', 'practiceTests'], {
      id: { type: 'string' },
      number: { type: 'integer' },
      title: { type: 'string' },
      readingMinutes: { type: 'integer' },
      edited: { type: 'boolean' },
      sections: {
        type: 'array',
        items: strict(['id', 'title', 'chapter', 'readingMinutes', 'edited', 'segmentIndex'], { id: { type: 'string' }, title: { type: ['string', 'null'] }, chapter: { type: ['string', 'null'] }, readingMinutes: { type: 'integer' }, edited: { type: 'boolean' }, segmentIndex: { type: 'integer' } }),
      },
      keyTermCount: { type: 'integer' },
      flashcardCount: { type: 'integer' },
      questionCount: { type: 'integer' },
      practiceQuestionCount: { type: 'integer' },
      practiceTests: { type: 'array', items: strict(['id', 'questionCount'], { id: { type: 'string' }, questionCount: { type: 'integer' } }) },
    }),
  },
  mockExam: strict(['questionCount', 'timeLimitMinutes', 'passPercent', 'modules'], { questionCount: { type: 'integer' }, timeLimitMinutes: { type: 'integer' }, passPercent: { type: 'integer' }, modules: { type: 'array', items: { type: 'string' } } }),
});

export const studyPackModuleSchema = strict(['activityId', 'version', 'revision', 'module'], {
  activityId: uuid,
  version: { type: 'string', enum: ['approved', 'working'] },
  revision: { type: 'integer' },
  module: strict(['id', 'number', 'title', 'readingMinutes', 'edited', 'keyTakeaway', 'keyPoints', 'sections', 'keyTerms', 'flashcards', 'questions', 'practiceTests'], {
    id: { type: 'string' },
    number: { type: 'integer' },
    title: { type: 'string' },
    readingMinutes: { type: 'integer' },
    edited: { type: 'boolean' },
    keyTakeaway: nullable(studentItem),
    keyPoints: { type: 'array', items: studentItem },
    sections: {
      type: 'array',
      items: strict(['id', 'title', 'chapter', 'readingMinutes', 'edited', 'keyPoints', 'visuals', 'cards', 'quickCheck'], {
        id: { type: 'string' },
        title: { type: ['string', 'null'] },
        chapter: { type: ['string', 'null'] },
        readingMinutes: { type: 'integer' },
        edited: { type: 'boolean' },
        keyPoints: { type: 'array', items: studentItem },
        visuals: { type: 'array', items: visual },
        cards: { type: 'array', items: readingCard },
        quickCheck: nullable(studentQuestion),
      }),
    },
    keyTerms: {
      type: 'array',
      items: strict(['id', 'term', 'definition', 'source', 'example', 'edited', 'team'], { id: { type: 'string' }, term: { type: 'string' }, definition: { type: 'string' }, source: nullableSource, example: nullable(example), edited: { type: 'boolean' }, team: { type: 'boolean' } }),
    },
    flashcards: {
      type: 'array',
      items: strict(['id', 'kind', 'front', 'back', 'source', 'edited', 'team'], {
        id: { type: 'string' },
        kind: { type: 'string', enum: ['term', 'definition', 'cloze', 'example'] },
        front: { type: 'string' },
        back: { type: 'string' },
        source: nullableSource,
        edited: { type: 'boolean' },
        team: { type: 'boolean' },
      }),
    },
    questions: { type: 'array', items: studentQuestion },
    practiceTests: { type: 'array', items: strict(['id', 'questionIds'], { id: { type: 'string' }, questionIds: { type: 'array', items: { type: 'string' } } }) },
  }),
});

export const studyPackAnswerSchema = strict(['choice'], { choice: { type: 'integer', minimum: 0, maximum: 3 } });
export const studyPackAnswerResultSchema = strict(['questionId', 'correct', 'correctIndex', 'explanations'], {
  questionId: { type: 'string' },
  correct: { type: 'boolean' },
  correctIndex: { type: 'integer', minimum: 0, maximum: 3 },
  explanations: { type: 'array', minItems: 4, maxItems: 4, items: explanation },
});

// ---- AP-STUDY-02 reader: own progress and private notes ----

export const studyPackSectionParamsSchema = strict(['id', 'activityId', 'sectionId'], { id: uuid, activityId: uuid, sectionId: { type: 'string', pattern: '^m[0-9]{1,2}s[0-9]{1,2}$' } });
export const studyPackProgressSchema = strict(['revision', 'readSectionIds', 'lastSectionId', 'noteSectionIds'], {
  revision: { type: 'integer' },
  readSectionIds: { type: 'array', items: { type: 'string' } },
  lastSectionId: { type: ['string', 'null'] },
  noteSectionIds: { type: 'array', items: { type: 'string' } },
});
export const studyPackReadSchema = strict(['read'], { read: { type: 'boolean' } });
export const studyPackPositionSchema = strict(['sectionId'], { sectionId: { type: 'string', pattern: '^m[0-9]{1,2}s[0-9]{1,2}$' } });
const note = strict(['sectionId', 'body', 'updatedAt'], { sectionId: { type: 'string' }, body: { type: 'string' }, updatedAt: { type: ['string', 'null'], format: 'date-time' } });
export const studyPackNoteSchema = note;
export const studyPackNoteListSchema = strict(['items'], { items: { type: 'array', items: note } });
export const studyPackNoteListQuerySchema = strict(['moduleId'], { moduleId: { type: 'string', pattern: '^m[0-9]{1,2}$' } });
export const studyPackNoteRequestSchema = strict(['body'], { body: { type: 'string', maxLength: 5000 } });

// ---- AP-STUDY-03 flashcards (Leitner), practice tests and the mock exam (ungraded) ----

const moduleState = { type: 'string', enum: ['not_started', 'reading', 'practising', 'mastered'] } as const;
export const studyPackProgressWithModulesSchema = strict(['revision', 'readSectionIds', 'lastSectionId', 'noteSectionIds', 'modules'], {
  revision: { type: 'integer' },
  readSectionIds: { type: 'array', items: { type: 'string' } },
  lastSectionId: { type: ['string', 'null'] },
  noteSectionIds: { type: 'array', items: { type: 'string' } },
  modules: {
    type: 'array',
    items: strict(['moduleId', 'state', 'readCount', 'sectionCount', 'bestPracticePercent'], {
      moduleId: { type: 'string' },
      state: moduleState,
      readCount: { type: 'integer' },
      sectionCount: { type: 'integer' },
      bestPracticePercent: { type: ['integer', 'null'] },
    }),
  },
});

const cardState = strict(['cardId', 'box', 'dueAt', 'wrongCount', 'lastResult', 'reviewedAt'], {
  cardId: { type: 'string' },
  box: { type: 'integer', minimum: 1, maximum: 5 },
  dueAt: dateTime,
  wrongCount: { type: 'integer' },
  lastResult: { type: 'string', enum: ['known', 'unknown'] },
  reviewedAt: dateTime,
});
export const studyPackCardStateSchema = cardState;
export const studyPackCardStateListSchema = strict(['now', 'items', 'practiceMistakeCardIds'], {
  now: dateTime,
  items: { type: 'array', items: cardState },
  // AP-STUDY-04: cards whose term was last answered wrong in a practice test or mock exam (and not known since).
  practiceMistakeCardIds: { type: 'array', items: { type: 'string' } },
});
export const studyPackCardParamsSchema = strict(['id', 'activityId', 'cardId'], { id: uuid, activityId: uuid, cardId: { type: 'string', pattern: CARD_ID } });
export const studyPackCardReviewSchema = strict(['known'], { known: { type: 'boolean' } });

export const studyPackAttemptStartSchema = strict(['kind'], {
  kind: { type: 'string', enum: ['practice', 'mock'] },
  testId: { type: 'string', pattern: '^m[0-9]{1,2}-pt[0-9]{1,2}$' },
  moduleId: { type: 'string', pattern: '^m[0-9]{1,2}$' },
  mode: { type: 'string', enum: ['exam', 'practice'] },
  restart: { type: 'boolean' },
});
export const studyPackAttemptParamsSchema = strict(['id', 'activityId', 'attemptId'], { id: uuid, activityId: uuid, attemptId: uuid });
export const studyPackAttemptAnswerParamsSchema = strict(['id', 'activityId', 'attemptId', 'questionId'], {
  id: uuid,
  activityId: uuid,
  attemptId: uuid,
  questionId: { type: 'string', pattern: ATTEMPT_QUESTION_ID },
});
export const studyPackAttemptListQuerySchema = { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', enum: ['practice', 'mock'] } } } as const;
export const studyPackAnswerSaveSchema = strict(['choice'], { choice: { type: ['integer', 'null'], minimum: 0, maximum: 3 }, flagged: { type: 'boolean' } });

const feedback = nullable(studyPackAnswerResultSchema);
const attemptQuestion = strict(['id', 'kind', 'prompt', 'options', 'sectionId', 'edited', 'team', 'moduleId', 'activityId', 'moduleTitle'], {
  id: { type: 'string' },
  kind: questionKind,
  prompt: { type: 'string' },
  options: fourStrings,
  sectionId: { type: 'string' },
  edited: { type: 'boolean' },
  team: { type: 'boolean' },
  moduleId: { type: 'string' },
  activityId: uuid,
  moduleTitle: { type: 'string' },
});
export const studyPackAnswerOutcomeSchema = strict(['questionId', 'choice', 'flagged', 'feedback'], {
  questionId: { type: 'string' },
  choice: { type: ['integer', 'null'] },
  flagged: { type: 'boolean' },
  feedback,
});
const attemptCommon = {
  id: uuid,
  activityId: uuid,
  kind: { type: 'string', enum: ['practice', 'mock'] },
  mode: { type: 'string', enum: ['exam', 'practice'] },
  testId: { type: ['string', 'null'] },
  moduleId: { type: ['string', 'null'] },
  revision: { type: 'integer' },
  status: { type: 'string', enum: ['in_progress', 'finished'] },
  startedAt: dateTime,
  deadlineAt: { type: ['string', 'null'], format: 'date-time' },
  finishedAt: { type: ['string', 'null'], format: 'date-time' },
  timedOut: { type: 'boolean' },
  timeLimitMinutes: { type: ['integer', 'null'] },
  passPercent: { type: ['integer', 'null'] },
  total: { type: 'integer' },
  answered: { type: 'integer' },
  percent: { type: ['integer', 'null'] },
  passed: { type: ['boolean', 'null'] },
} as const;
const attemptCommonKeys = Object.keys(attemptCommon) as Array<keyof typeof attemptCommon>;
export const studyPackAttemptSummaryListSchema = strict(['items'], { items: { type: 'array', items: strict(attemptCommonKeys, attemptCommon) } });
export const studyPackAttemptSchema = strict([...attemptCommonKeys, 'now', 'questions', 'answers', 'result'], {
  ...attemptCommon,
  now: dateTime,
  questions: { type: 'array', items: attemptQuestion },
  answers: { type: 'array', items: studyPackAnswerOutcomeSchema },
  result: nullable(
    strict(['correctCount', 'total', 'percent', 'passed', 'modules'], {
      correctCount: { type: 'integer' },
      total: { type: 'integer' },
      percent: { type: 'integer' },
      passed: { type: ['boolean', 'null'] },
      modules: { type: 'array', items: strict(['activityId', 'moduleId', 'title', 'correct', 'total'], { activityId: { type: ['string', 'null'], format: 'uuid' }, moduleId: { type: 'string' }, title: { type: 'string' }, correct: { type: 'integer' }, total: { type: 'integer' } }) },
    }),
  ),
});

// ---- AP-STUDY-04 the reader's summary of a course's study packs, and the course team's insights per module ----

const moduleSummary = strict(['id', 'number', 'title', 'readingMinutes', 'state', 'readCount', 'sectionCount', 'bestPracticePercent', 'remainingMinutes', 'nextSection', 'questionCount', 'practiceQuestionCount'], {
  id: { type: 'string' },
  number: { type: 'integer' },
  title: { type: 'string' },
  readingMinutes: { type: 'integer' },
  state: moduleState,
  readCount: { type: 'integer' },
  sectionCount: { type: 'integer' },
  bestPracticePercent: { type: ['integer', 'null'] },
  remainingMinutes: { type: 'integer' },
  nextSection: nullable(strict(['id', 'title'], { id: { type: 'string' }, title: { type: ['string', 'null'] } })),
  questionCount: { type: 'integer' },
  practiceQuestionCount: { type: 'integer' },
});

export const studyPackCourseSummarySchema = strict(['items'], {
  items: {
    type: 'array',
    items: strict(
      ['activityId', 'title', 'language', 'revision', 'moduleCount', 'masteredCount', 'sectionCount', 'readCount', 'cardCount', 'dueCards', 'started', 'continue', 'modules'],
      {
        activityId: uuid,
        title: { type: 'string' },
        language: { type: 'string', enum: ['en', 'es'] },
        revision: { type: 'integer' },
        moduleCount: { type: 'integer' },
        masteredCount: { type: 'integer' },
        sectionCount: { type: 'integer' },
        readCount: { type: 'integer' },
        cardCount: { type: 'integer' },
        dueCards: { type: 'integer' },
        started: { type: 'boolean' },
        continue: { anyOf: [strict(['moduleId', 'sectionId'], { moduleId: { type: 'string' }, sectionId: { type: 'string' } }), { type: 'null' }] },
        modules: { type: 'array', items: moduleSummary },
      },
    ),
  },
});

export const studyPackInsightsSchema = strict(['activityId', 'revision', 'language', 'studentCount', 'modules'], {
  activityId: uuid,
  revision: { type: 'integer' },
  language: { type: 'string', enum: ['en', 'es'] },
  studentCount: { type: 'integer' },
  modules: {
    type: 'array',
    items: strict(['moduleId', 'number', 'title', 'started', 'mastered', 'practiced', 'averageBestPracticePercent', 'mostMissed'], {
      moduleId: { type: 'string' },
      number: { type: 'integer' },
      title: { type: 'string' },
      started: { type: 'integer' },
      mastered: { type: 'integer' },
      practiced: { type: 'integer' },
      averageBestPracticePercent: { type: ['integer', 'null'] },
      mostMissed: {
        type: 'array',
        items: strict(['questionId', 'kind', 'prompt', 'options', 'correctIndex', 'answered', 'wrong', 'optionCounts'], {
          questionId: { type: 'string' },
          kind: { type: 'string', enum: ['term_for_definition', 'definition_for_term', 'cloze'] },
          prompt: { type: 'string' },
          options: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'string' } },
          correctIndex: { type: 'integer', minimum: 0, maximum: 3 },
          answered: { type: 'integer' },
          wrong: { type: 'integer' },
          optionCounts: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'integer' } },
        }),
      },
    }),
  },
});

/** AP-STUDY-07A: `GET /courses/:id/study-packs/me?activityId=` (one document's summary, for its document page). */
export const studyPackCourseSummaryQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: { activityId: uuid, view: { type: 'string', enum: ['student'] } },
} as const;

// ---- AP-STUDY-07A Administration › Study packs ----

export const OVERVIEW_STATUSES = ['none', 'draft', 'submitted', 'approved', 'failed'] as const;
export type OverviewStatus = (typeof OVERVIEW_STATUSES)[number];
const failure = nullable(strict(['code', 'message'], { code: { type: 'string' }, message: { type: 'string' } }));
const courseRef = strict(['id', 'code', 'title'], { id: uuid, code: { type: 'string' }, title: { type: 'string' } });

export const studyPackOverviewQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: OVERVIEW_STATUSES },
    courseId: uuid,
    page: { type: 'integer', minimum: 1, maximum: 10000, default: 1 },
    pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
  },
} as const;

export const studyPackOverviewRowSchema = strict(
  ['activityId', 'documentId', 'course', 'section', 'title', 'fileName', 'status', 'revision', 'generatorVersion', 'outdated', 'live', 'failure', 'reading', 'updatedAt'],
  {
    activityId: uuid,
    documentId: uuid,
    course: courseRef,
    section: strict(['id', 'title'], { id: uuid, title: { type: 'string' } }),
    title: { type: 'string' },
    fileName: { type: 'string' },
    status: { type: 'string', enum: OVERVIEW_STATUSES },
    revision: { type: ['integer', 'null'] },
    generatorVersion: { type: ['string', 'null'] },
    outdated: { type: 'boolean' },
    live: nullable(strict(['revision', 'generatorVersion'], { revision: { type: 'integer' }, generatorVersion: { type: 'string' } })),
    failure,
    reading: nullable(strict(['pagesRead', 'pageCount'], { pagesRead: { type: 'integer', minimum: 0 }, pageCount: { type: ['integer', 'null'], minimum: 0 } })),
    updatedAt: { type: ['string', 'null'], format: 'date-time' },
  },
);

const count = { type: 'integer', minimum: 0 } as const;
export const studyPackOverviewPageSchema = strict(['items', 'total', 'page', 'pageSize', 'generatorVersion', 'counts', 'courses'], {
  items: { type: 'array', items: studyPackOverviewRowSchema },
  total: count,
  page: { type: 'integer', minimum: 1 },
  pageSize: { type: 'integer', minimum: 1 },
  generatorVersion: { type: 'string' },
  counts: strict(['none', 'draft', 'submitted', 'approved', 'failed', 'outdated'], { none: count, draft: count, submitted: count, approved: count, failed: count, outdated: count }),
  courses: { type: 'array', items: courseRef },
});

export const studyPackBatchRequestSchema = strict(['mode'], { mode: { type: 'string', enum: ['missing', 'outdated'] }, courseId: uuid });

const processed = {
  type: 'array',
  items: strict(['activityId', 'courseId', 'title', 'outcome', 'revision', 'failure'], {
    activityId: uuid,
    courseId: uuid,
    title: { type: 'string' },
    outcome: { type: 'string', enum: ['published', 'draft', 'failed', 'skipped', 'reading'] },
    revision: { type: ['integer', 'null'] },
    failure,
  }),
} as const;
export const studyPackBatchResultSchema = strict(['mode', 'processed', 'remaining'], { mode: { type: 'string', enum: ['missing', 'outdated'] }, processed, remaining: count });

// AP-REBUILD-01 C1: every study pack of one course; `next` goes into the following request's `after`.
export const studyPackCourseRebuildSchema = { ...strict([], { after: uuid }), type: ['object', 'null'] } as const;
export const studyPackCourseRebuildResultSchema = strict(['processed', 'total', 'remaining', 'next'], { processed, total: count, remaining: count, next: { type: ['string', 'null'], format: 'uuid' } });

export const studyPackActivityParamsSchema = strict(['activityId'], { activityId: uuid });

// ---- AP-STUDY-07B course-team terms and questions ----

const teamTarget = { type: 'string', pattern: '^(?:m[0-9]{1,3}|exam)$' } as const;
const nonEmpty = (max: number) => ({ type: 'string', minLength: 1, maxLength: max, pattern: '\\S' }) as const;
const pageNumber = { type: 'integer', minimum: 1, maximum: 100000 } as const;
const draftRevision = { type: 'integer', minimum: 1 } as const;

export const studyPackTeamTermSchema = strict(['revision', 'moduleId', 'term', 'definition'], {
  revision: draftRevision,
  moduleId: { type: 'string', pattern: '^m[0-9]{1,3}$' },
  term: nonEmpty(120),
  definition: nonEmpty(1000),
  page: pageNumber,
});

export const studyPackTeamQuestionSchema = strict(['revision', 'target', 'prompt', 'options', 'correct'], {
  revision: draftRevision,
  target: teamTarget,
  prompt: nonEmpty(2000),
  options: { type: 'array', minItems: 4, maxItems: 4, items: nonEmpty(500) },
  correct: { type: 'integer', minimum: 0, maximum: 3 },
  explanations: { type: 'array', minItems: 4, maxItems: 4, items: { type: ['string', 'null'], maxLength: 1000 } },
  page: pageNumber,
});

export const studyPackQuestionImportSchema = strict(['mode', 'format', 'text', 'target'], {
  mode: { type: 'string', enum: ['preview', 'apply'] },
  format: { type: 'string', enum: ['aiken', 'csv'] },
  text: { type: 'string', minLength: 1 },
  target: teamTarget,
  revision: draftRevision,
});

export const studyPackUnplacedParamsSchema = strict(['id', 'activityId', 'itemId'], { id: uuid, activityId: uuid, itemId: { type: 'string', pattern: '^[A-Za-z0-9-]{1,40}$' } });
export const studyPackUnplacedMoveSchema = strict(['revision', 'target'], { revision: draftRevision, target: teamTarget });

export const studyPackInReviewSchema = strict(['items'], {
  items: {
    type: 'array',
    items: strict(['activityId', 'title', 'sectionId', 'sectionTitle', 'revision', 'submittedAt'], {
      activityId: uuid,
      title: { type: 'string' },
      sectionId: uuid,
      sectionTitle: { type: 'string' },
      revision: { type: 'integer' },
      submittedAt: nullable(dateTime),
    }),
  },
});
