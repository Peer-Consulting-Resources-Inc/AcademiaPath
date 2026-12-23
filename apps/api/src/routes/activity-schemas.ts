import { LESSON_FORMATS } from '../content/lesson.js';
import { RESOURCE_KINDS } from '../content/urls.js';
import { activityReviewStatusEnum } from '../db/schema/index.js';
import { GRADING_METHODS } from '../scorm/activity.js';

// JSON schemas mirroring the content endpoints in packages/contract/openapi.yaml.

/**
 * `file` activities are documents: created only by the upload endpoint (routes/documents.ts). `scorm` activities are
 * SCORM packages: created only by theirs (routes/scorm-activities.ts), and offered only while SCORM is on (scorm/switch.ts).
 */
export const CONTENT_TYPES = ['page', 'link', 'quiz', 'assignment', 'file', 'scorm'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

const uuid = { type: 'string', format: 'uuid' } as const;
const nullableUuid = { type: ['string', 'null'], format: 'uuid' } as const;
const nullableDateTime = { type: ['string', 'null'], format: 'date-time' } as const;
const dateTime = { type: 'string', format: 'date-time' } as const;
/** Bounded string that must contain at least one non-whitespace character. */
const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength, pattern: '\\S' }) as const;

/** AP-CONTENT-01: `format` absent or 'plain' keeps the lesson plain text; 'markdown' is checked by content/lesson.ts. */
const pageFields = { title: text(200), body: text(20000), format: { type: 'string', enum: LESSON_FORMATS } } as const;
const linkFields = {
  title: text(200),
  url: { type: 'string', minLength: 1, maxLength: 2048 },
  description: { type: 'string', maxLength: 1000 },
  /** AP-021: what the link points to. Every kind is only a link; nothing is embedded. */
  kind: { type: 'string', enum: RESOURCE_KINDS },
} as const;

const quizSettingsFields = {
  title: text(200),
  instructions: { type: 'string', maxLength: 5000 },
  attemptLimit: { type: 'integer', minimum: 1, maximum: 10 },
  timeLimitMinutes: { type: ['integer', 'null'], minimum: 1, maximum: 300 },
  shuffleQuestions: { type: 'boolean' },
  shuffleOptions: { type: 'boolean' },
  /** AP-022 assessment policies (defaults keep earlier quizzes unchanged). */
  passingScorePercent: { type: ['integer', 'null'], minimum: 1, maximum: 100 },
  showFeedback: { type: 'boolean' },
  questionsPerAttempt: { type: ['integer', 'null'], minimum: 1, maximum: 100 },
} as const;

/** AP-RUBRIC-01: optional performance levels, highest first (point rules are checked by assignments/model.ts). */
const levelInput = {
  type: 'object',
  required: ['title', 'points'],
  additionalProperties: false,
  properties: { title: text(100), description: { type: ['string', 'null'], maxLength: 1000 }, points: { type: 'integer', minimum: 0, maximum: 100 } },
} as const;

/** An assignment rubric as authored; AP-RUBRIC-02 rubric templates use this same schema for their criteria. */
export const rubricInputSchema = {
  type: 'array',
  minItems: 1,
  maxItems: 20,
  items: {
    type: 'object',
    required: ['title', 'maxPoints'],
    additionalProperties: false,
    properties: {
      title: text(200),
      description: { type: 'string', maxLength: 1000 },
      maxPoints: { type: 'integer', minimum: 1, maximum: 100 },
      levels: { type: 'array', minItems: 2, maxItems: 6, items: levelInput },
    },
  },
} as const;

const assignmentFields = {
  title: text(200),
  instructions: text(20000),
  dueAt: dateTime,
  lateUntil: nullableDateTime,
  rubric: rubricInputSchema,
} as const;

export const courseSectionParamsSchema = {
  type: 'object',
  required: ['id', 'sectionId'],
  additionalProperties: false,
  properties: { id: uuid, sectionId: uuid },
} as const;

export const courseActivityParamsSchema = {
  type: 'object',
  required: ['id', 'activityId'],
  additionalProperties: false,
  properties: { id: uuid, activityId: uuid },
} as const;

export const activityCreateSchema = {
  oneOf: [
    {
      type: 'object',
      required: ['type', 'title', 'body'],
      additionalProperties: false,
      properties: { type: { type: 'string', const: 'page' }, ...pageFields, folderId: uuid },
    },
    {
      type: 'object',
      required: ['type', 'title', 'url'],
      additionalProperties: false,
      properties: { type: { type: 'string', const: 'link' }, ...linkFields, folderId: uuid },
    },
    {
      type: 'object',
      required: ['type', 'title', 'attemptLimit'],
      additionalProperties: false,
      properties: { type: { type: 'string', const: 'quiz' }, ...quizSettingsFields },
    },
    {
      type: 'object',
      required: ['type', 'title', 'instructions', 'dueAt', 'rubric'],
      additionalProperties: false,
      properties: { type: { type: 'string', const: 'assignment' }, ...assignmentFields },
    },
  ],
} as const;

export const activityUpdateSchema = {
  oneOf: [
    { type: 'object', required: ['title', 'body'], additionalProperties: false, properties: pageFields },
    { type: 'object', required: ['title', 'url'], additionalProperties: false, properties: linkFields },
    { type: 'object', required: ['title', 'attemptLimit'], additionalProperties: false, properties: quizSettingsFields },
    { type: 'object', required: ['title', 'instructions', 'dueAt', 'rubric'], additionalProperties: false, properties: assignmentFields },
    // AP-SCORM-02: a SCORM activity's settings; its package is replaced by uploading a new one.
    { type: 'object', required: ['title', 'gradingMethod'], additionalProperties: false, properties: { title: text(200), gradingMethod: { type: 'string', enum: GRADING_METHODS } } },
  ],
} as const;

export const activityReviewSchema = {
  type: 'object',
  required: ['decision'],
  additionalProperties: false,
  properties: {
    decision: { type: 'string', enum: ['approve', 'return'] },
    comment: text(2000),
  },
} as const;

/** AP-RUBRIC-01: a rubric criterion as shown; `levels` is empty for criteria graded by points. */
export const rubricLevelView = {
  type: 'object',
  required: ['id', 'title', 'description', 'points'],
  additionalProperties: false,
  properties: { id: uuid, title: { type: 'string' }, description: { type: ['string', 'null'] }, points: { type: 'integer' } },
} as const;
export const rubricCriterionView = {
  type: 'object',
  required: ['id', 'title', 'description', 'maxPoints', 'levels'],
  additionalProperties: false,
  properties: {
    id: uuid,
    title: { type: 'string' },
    description: { type: ['string', 'null'] },
    maxPoints: { type: 'integer' },
    levels: { type: 'array', maxItems: 6, items: rubricLevelView },
  },
} as const;

const contentSchema = {
  type: 'object',
  additionalProperties: false,
  // Quiz content is a summary only: questions and answer keys are never part of an activity.
  // Document content is file metadata only; text and summaries come from the document endpoint.
  properties: {
    documentId: uuid,
    fileName: { type: 'string' },
    // Documents: the file format; lessons (AP-CONTENT-01): 'plain' or 'markdown'. The contract keeps them in separate schemas.
    format: { type: 'string', enum: ['pdf', 'docx', 'pptx', ...LESSON_FORMATS] },
    summaryRevision: { type: 'integer' },
    body: { type: 'string' },
    url: { type: 'string' },
    description: { type: ['string', 'null'] },
    kind: { type: 'string', enum: RESOURCE_KINDS },
    instructions: { type: ['string', 'null'] },
    attemptLimit: { type: 'integer' },
    timeLimitMinutes: { type: ['integer', 'null'] },
    shuffleQuestions: { type: 'boolean' },
    shuffleOptions: { type: 'boolean' },
    passingScorePercent: { type: ['integer', 'null'] },
    showFeedback: { type: 'boolean' },
    questionsPerAttempt: { type: ['integer', 'null'] },
    questionCount: { type: 'integer' },
    totalPoints: { type: 'integer' },
    dueAt: dateTime,
    lateUntil: nullableDateTime,
    rubric: { type: 'array', items: rubricCriterionView },
    // AP-SCORM-02 (with fileName).
    standard: { type: 'string', enum: ['scorm_1_2', 'scorm_2004'] },
    itemCount: { type: 'integer' },
    sequencing: { type: 'boolean' },
    gradingMethod: { type: 'string', enum: GRADING_METHODS },
  },
} as const;

export const activitySchema = {
  type: 'object',
  required: ['id', 'courseId', 'sectionId', 'folderId', 'type', 'position', 'isVisible', 'title', 'content', 'review', 'liveVersion', 'createdAt', 'updatedAt'],
  additionalProperties: false,
  properties: {
    id: uuid,
    courseId: uuid,
    sectionId: uuid,
    folderId: nullableUuid,
    type: { type: 'string', enum: CONTENT_TYPES },
    position: { type: 'integer' },
    isVisible: { type: 'boolean' },
    // AP-STUDY-07A: file activities only.
    mainStudyDocument: { type: 'boolean' },
    title: { type: 'string' },
    content: contentSchema,
    review: {
      type: ['object', 'null'],
      required: ['status', 'comment', 'submittedAt', 'submittedByUserId', 'reviewedAt', 'reviewedByUserId'],
      additionalProperties: false,
      properties: {
        status: { type: 'string', enum: activityReviewStatusEnum.enumValues },
        comment: { type: ['string', 'null'] },
        submittedAt: nullableDateTime,
        submittedByUserId: nullableUuid,
        reviewedAt: nullableDateTime,
        reviewedByUserId: nullableUuid,
      },
    },
    liveVersion: {
      type: ['object', 'null'],
      required: ['title', 'content', 'approvedAt'],
      additionalProperties: false,
      properties: { title: { type: 'string' }, content: contentSchema, approvedAt: dateTime },
    },
    createdAt: dateTime,
    updatedAt: dateTime,
  },
} as const;
