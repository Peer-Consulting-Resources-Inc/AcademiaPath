// JSON schemas mirroring the AP-SETUP-01 syllabus endpoints in packages/contract/openapi.yaml.
import { courseSectionSchema, courseTemplateVersionSchema } from './course-schemas.js';

const nullableInteger = { type: ['integer', 'null'] } as const;
const language = { type: 'string', enum: ['en', 'es'] } as const;

const syllabusModuleSchema = {
  type: 'object',
  required: ['number', 'kind', 'title', 'topics', 'truncated', 'page'],
  additionalProperties: false,
  properties: {
    number: nullableInteger,
    kind: { type: 'string', enum: ['module', 'unit', 'chapter', 'week', 'session'] },
    title: { type: 'string' },
    topics: { type: 'array', maxItems: 20, items: { type: 'string' } },
    truncated: { type: 'boolean' },
    page: nullableInteger,
  },
} as const;

const syllabusPartSchema = {
  type: 'object',
  required: ['title', 'lines', 'page'],
  additionalProperties: false,
  properties: { title: { type: 'string' }, lines: { type: 'array', maxItems: 50, items: { type: 'string' } }, page: nullableInteger },
} as const;

export const syllabusPreviewSchema = {
  type: 'object',
  required: ['fileName', 'language', 'existingSections', 'modules', 'unused'],
  additionalProperties: false,
  properties: {
    fileName: { type: 'string' },
    language,
    existingSections: { type: 'integer', minimum: 0 },
    modules: { type: 'array', maxItems: 50, items: syllabusModuleSchema },
    unused: { type: 'array', maxItems: 30, items: syllabusPartSchema },
  },
} as const;

const applyModules = {
  type: 'array',
  minItems: 1,
  maxItems: 50,
  items: {
    type: 'object',
    required: ['title', 'topics'],
    additionalProperties: false,
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 180, pattern: '\\S' },
      topics: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 300, pattern: '\\S' } },
    },
  },
} as const;

export const syllabusApplySchema = {
  type: 'object',
  required: ['language', 'modules'],
  additionalProperties: false,
  properties: { language, modules: applyModules },
} as const;

export const syllabusApplySubjectSchema = {
  type: 'object',
  required: ['baseVersion', 'language', 'modules'],
  additionalProperties: false,
  properties: { baseVersion: { type: 'integer', minimum: 1 }, language, modules: applyModules },
} as const;

export const syllabusAppliedCourseSchema = {
  type: 'object',
  required: ['existingCount', 'sections'],
  additionalProperties: false,
  properties: { existingCount: { type: 'integer', minimum: 0 }, sections: { type: 'array', items: courseSectionSchema } },
} as const;

export const syllabusAppliedSubjectSchema = {
  type: 'object',
  required: ['existingCount', 'addedCount', 'version'],
  additionalProperties: false,
  properties: { existingCount: { type: 'integer', minimum: 0 }, addedCount: { type: 'integer', minimum: 1 }, version: courseTemplateVersionSchema },
} as const;
