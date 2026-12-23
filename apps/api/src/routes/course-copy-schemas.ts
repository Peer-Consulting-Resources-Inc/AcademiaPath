// JSON schemas mirroring the AP-TERM-01 content copy endpoints in packages/contract/openapi.yaml.
import { courseStatusEnum } from '../db/schema/index.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const count = { type: 'integer', minimum: 0 } as const;
const courseStatus = { type: 'string', enum: courseStatusEnum.enumValues } as const;

const termSchema = {
  type: 'object',
  required: ['id', 'code', 'name', 'startsOn'],
  additionalProperties: false,
  properties: { id: uuid, code: { type: 'string' }, name: { type: 'string' }, startsOn: { type: 'string', format: 'date' } },
} as const;

export const courseCopySourceListSchema = {
  type: 'object',
  required: ['items'],
  additionalProperties: false,
  properties: {
    items: {
      type: 'array',
      maxItems: 200,
      items: {
        type: 'object',
        required: ['id', 'code', 'title', 'status', 'term', 'sameSubject', 'activityCount'],
        additionalProperties: false,
        properties: { id: uuid, code: { type: 'string' }, title: { type: 'string' }, status: courseStatus, term: termSchema, sameSubject: { type: 'boolean' }, activityCount: count },
      },
    },
  },
} as const;

const countsSchema = {
  type: 'object',
  required: ['sections', 'sectionsReused', 'prerequisites', 'folders', 'lessons', 'links', 'documents', 'quizzes', 'questions', 'assignments', 'rubricTemplates', 'studyPacks', 'certificatePolicy', 'examFacts', 'scormPackages', 'announcements', 'calendarEvents'],
  additionalProperties: false,
  properties: {
    sections: count,
    sectionsReused: count,
    prerequisites: count,
    folders: count,
    lessons: count,
    links: count,
    documents: count,
    quizzes: count,
    questions: count,
    assignments: count,
    rubricTemplates: count,
    studyPacks: count,
    certificatePolicy: { type: 'integer', minimum: 0, maximum: 1 },
    examFacts: { type: 'integer', minimum: 0, maximum: 1 },
    scormPackages: count,
    announcements: count,
    calendarEvents: count,
  },
} as const;

export const courseCopyPreviewQuerySchema = {
  type: 'object',
  required: ['sourceCourseId'],
  additionalProperties: false,
  properties: { sourceCourseId: uuid, announcements: { type: 'boolean', default: false }, calendarEvents: { type: 'boolean', default: false } },
} as const;

export const courseCopyPreviewSchema = {
  type: 'object',
  required: ['source', 'target', 'shiftDays', 'targetActivityCount', 'appendRequired', 'counts', 'available', 'documents', 'dates'],
  additionalProperties: false,
  properties: {
    source: {
      type: 'object',
      required: ['id', 'code', 'title', 'term'],
      additionalProperties: false,
      properties: { id: uuid, code: { type: 'string' }, title: { type: 'string' }, term: termSchema },
    },
    target: {
      type: 'object',
      required: ['id', 'code', 'title', 'status', 'term'],
      additionalProperties: false,
      properties: { id: uuid, code: { type: 'string' }, title: { type: 'string' }, status: courseStatus, term: termSchema },
    },
    shiftDays: { type: 'integer' },
    targetActivityCount: count,
    appendRequired: { type: 'boolean' },
    counts: countsSchema,
    available: {
      type: 'object',
      required: ['announcements', 'calendarEvents'],
      additionalProperties: false,
      properties: { announcements: count, calendarEvents: count },
    },
    documents: {
      type: 'array',
      items: {
        type: 'object',
        required: ['activityId', 'sectionTitle', 'title', 'fileName', 'format', 'byteSize', 'mainStudyDocument', 'approved', 'studyPack'],
        additionalProperties: false,
        properties: {
          activityId: uuid,
          sectionTitle: { type: 'string' },
          title: { type: 'string' },
          fileName: { type: 'string' },
          format: { type: 'string', enum: ['pdf', 'docx', 'pptx'] },
          byteSize: count,
          mainStudyDocument: { type: 'boolean' },
          approved: { type: 'boolean' },
          studyPack: { type: 'string', enum: ['approved', 'draft', 'none'] },
        },
      },
    },
    dates: {
      type: 'array',
      items: {
        type: 'object',
        required: ['kind', 'title', 'from', 'to'],
        additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: ['assignment_due', 'assignment_late_until', 'announcement_publish', 'event_start', 'event_end'] },
          title: { type: 'string' },
          approvedVersion: { type: 'boolean' },
          from: { type: 'string' },
          to: { type: 'string' },
        },
      },
    },
  },
} as const;

export const courseCopyStartSchema = {
  type: 'object',
  required: ['sourceCourseId'],
  additionalProperties: false,
  properties: { sourceCourseId: uuid, append: { type: 'boolean', default: false }, announcements: { type: 'boolean', default: false }, calendarEvents: { type: 'boolean', default: false } },
} as const;

export const courseCopyBatchSchema = {
  type: 'object',
  required: ['copyId'],
  additionalProperties: false,
  properties: { copyId: uuid },
} as const;

export const courseCopySchema = {
  type: 'object',
  required: ['id', 'status', 'source', 'shiftDays', 'options', 'done', 'total', 'counts', 'skipped', 'createdAt', 'completedAt'],
  additionalProperties: false,
  properties: {
    id: uuid,
    status: { type: 'string', enum: ['running', 'completed'] },
    source: { type: 'object', required: ['id', 'code', 'title'], additionalProperties: false, properties: { id: uuid, code: { type: 'string' }, title: { type: 'string' } } },
    shiftDays: { type: 'integer' },
    options: {
      type: 'object',
      required: ['append', 'announcements', 'calendarEvents'],
      additionalProperties: false,
      properties: { append: { type: 'boolean' }, announcements: { type: 'boolean' }, calendarEvents: { type: 'boolean' } },
    },
    done: count,
    total: { type: 'integer', minimum: 1 },
    counts: countsSchema,
    skipped: {
      type: 'array',
      items: {
        type: 'object',
        required: ['title', 'reason'],
        additionalProperties: false,
        properties: { title: { type: 'string' }, reason: { type: 'string', enum: ['FILE_MISSING', 'SOURCE_REMOVED'] } },
      },
    },
    createdAt: { type: 'string', format: 'date-time' },
    completedAt: { type: ['string', 'null'], format: 'date-time' },
  },
} as const;

export const courseCopyStateSchema = {
  type: 'object',
  required: ['copy'],
  additionalProperties: false,
  properties: { copy: { oneOf: [courseCopySchema, { type: 'null' }] } },
} as const;
