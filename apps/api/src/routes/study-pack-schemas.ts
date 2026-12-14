// JSON schemas mirroring the study pack endpoints in packages/contract/openapi.yaml (AP-STUDY-01). The student views are
// strict (`additionalProperties: false` everywhere), so the correct option and the explanations can never be serialized
// to a student even if a handler passed them along.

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
const questionKind = { type: 'string', enum: ['term_for_definition', 'definition_for_term', 'cloze'] } as const;
const explanation = strict(['term', 'quote', 'source'], { term: { type: ['string', 'null'] }, quote: { type: 'string' }, source });
const fourStrings = { type: 'array', minItems: 4, maxItems: 4, items: { type: 'string' } } as const;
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
    failure: nullable(strict(['code', 'message'], { code: { type: 'string', enum: ['no_text', 'no_content', 'too_large', 'timeout', 'error'] }, message: { type: 'string' } })),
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
    pack: nullable({ type: 'object', additionalProperties: true }),
  },
);

export const studyPackStaffViewSchema = strict(['activityId', 'documentId', 'working', 'live', 'permissions'], {
  activityId: uuid,
  documentId: uuid,
  working: nullable(revision),
  live: nullable(revision),
  permissions: strict(['edit', 'submit', 'review'], { edit: { type: 'boolean' }, submit: { type: 'boolean' }, review: { type: 'boolean' } }),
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
      target: { type: 'string', enum: ['module', 'section', 'keyPoint', 'term', 'flashcard', 'question'] },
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
export const studyPackQuestionParamsSchema = strict(['id', 'activityId', 'questionId'], { id: uuid, activityId: uuid, questionId: { type: 'string', pattern: '^m[0-9]{1,2}-q[0-9]{1,3}$' } });

const studentItem = strict(['id', 'text', 'source', 'edited'], { id: { type: 'string' }, text: { type: 'string' }, source, edited: { type: 'boolean' } });
const studentQuestion = strict(['id', 'kind', 'prompt', 'options', 'sectionId', 'edited'], { id: { type: 'string' }, kind: questionKind, prompt: { type: 'string' }, options: fourStrings, sectionId: { type: 'string' }, edited: { type: 'boolean' } });

export const studyPackOutlineSchema = strict(['activityId', 'version', 'revision', 'generator', 'generatorVersion', 'language', 'modules', 'mockExam'], {
  activityId: uuid,
  version: { type: 'string', enum: ['approved', 'working'] },
  revision: { type: 'integer' },
  generator: { type: 'string' },
  generatorVersion: { type: 'string' },
  language: { type: 'string', enum: ['en', 'es'] },
  modules: {
    type: 'array',
    items: strict(['id', 'number', 'title', 'readingMinutes', 'edited', 'sections', 'keyTermCount', 'flashcardCount', 'questionCount', 'practiceTests'], {
      id: { type: 'string' },
      number: { type: 'integer' },
      title: { type: 'string' },
      readingMinutes: { type: 'integer' },
      edited: { type: 'boolean' },
      sections: {
        type: 'array',
        items: strict(['id', 'title', 'readingMinutes', 'edited', 'segmentIndex'], { id: { type: 'string' }, title: { type: ['string', 'null'] }, readingMinutes: { type: 'integer' }, edited: { type: 'boolean' }, segmentIndex: { type: 'integer' } }),
      },
      keyTermCount: { type: 'integer' },
      flashcardCount: { type: 'integer' },
      questionCount: { type: 'integer' },
      practiceTests: { type: 'array', items: strict(['id', 'questionCount'], { id: { type: 'string' }, questionCount: { type: 'integer' } }) },
    }),
  },
  mockExam: strict(['questionCount', 'timeLimitMinutes', 'passPercent'], { questionCount: { type: 'integer' }, timeLimitMinutes: { type: 'integer' }, passPercent: { type: 'integer' } }),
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
      items: strict(['id', 'title', 'readingMinutes', 'edited', 'keyPoints', 'cards', 'quickCheck'], {
        id: { type: 'string' },
        title: { type: ['string', 'null'] },
        readingMinutes: { type: 'integer' },
        edited: { type: 'boolean' },
        keyPoints: { type: 'array', items: studentItem },
        cards: { type: 'array', items: readingCard },
        quickCheck: nullable(studentQuestion),
      }),
    },
    keyTerms: {
      type: 'array',
      items: strict(['id', 'term', 'definition', 'source', 'example', 'edited'], { id: { type: 'string' }, term: { type: 'string' }, definition: { type: 'string' }, source, example: nullable(example), edited: { type: 'boolean' } }),
    },
    flashcards: {
      type: 'array',
      items: strict(['id', 'kind', 'front', 'back', 'source', 'edited'], {
        id: { type: 'string' },
        kind: { type: 'string', enum: ['term', 'definition', 'cloze', 'example'] },
        front: { type: 'string' },
        back: { type: 'string' },
        source,
        edited: { type: 'boolean' },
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
