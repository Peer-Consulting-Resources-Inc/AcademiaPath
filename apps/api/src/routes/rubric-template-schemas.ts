// JSON schemas mirroring the AP-RUBRIC-02 rubric template operations in packages/contract/openapi.yaml.
import { rubricCriterionView, rubricInputSchema } from './activity-schemas.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const dateTime = { type: 'string', format: 'date-time' } as const;

export const sharedTemplateParamsSchema = { type: 'object', required: ['templateId'], additionalProperties: false, properties: { templateId: uuid } } as const;
export const courseTemplateParamsSchema = {
  type: 'object',
  required: ['id', 'templateId'],
  additionalProperties: false,
  properties: { id: uuid, templateId: uuid },
} as const;

/** A template as written by its author: the criteria use the assignment rubric schema itself (same rules, same errors). */
export const rubricTemplateInputSchema = {
  type: 'object',
  required: ['title', 'criteria'],
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' },
    description: { type: ['string', 'null'], maxLength: 1000 },
    criteria: rubricInputSchema,
  },
} as const;

export const rubricTemplateSchema = {
  type: 'object',
  required: ['id', 'scope', 'courseId', 'title', 'description', 'criteria', 'totalPoints', 'createdAt', 'updatedAt'],
  additionalProperties: false,
  properties: {
    id: uuid,
    scope: { type: 'string', enum: ['course', 'shared'] },
    courseId: { type: ['string', 'null'], format: 'uuid' },
    title: { type: 'string' },
    description: { type: ['string', 'null'] },
    criteria: { type: 'array', items: rubricCriterionView },
    totalPoints: { type: 'integer' },
    createdAt: dateTime,
    updatedAt: dateTime,
  },
} as const;

export const rubricTemplateListSchema = {
  type: 'object',
  required: ['items'],
  additionalProperties: false,
  properties: { items: { type: 'array', items: rubricTemplateSchema } },
} as const;

/** Applying a template to an assignment: only the template is named; the copy is made by the server. */
export const rubricTemplateApplySchema = { type: 'object', required: ['templateId'], additionalProperties: false, properties: { templateId: uuid } } as const;
