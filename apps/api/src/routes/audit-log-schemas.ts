/**
 * AP-AUDIT-01 request and response schemas for the administrators' audit log viewer (strict: unknown fields are
 * refused, dates are calendar dates, ids are UUIDs and actions come from the known list).
 */
import { AUDIT_ACTIONS } from '../audit-log/actions.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../http/pagination.js';

export const MAX_AUDIT_RANGE_DAYS = 366;
export const MAX_AUDIT_EXPORT_ROWS = 10_000;
export const MAX_AUDIT_ACTIONS = 20;

const uuid = { type: 'string', format: 'uuid' } as const;

const filterProperties = {
  from: { type: 'string', format: 'date' },
  to: { type: 'string', format: 'date' },
  actorId: uuid,
  action: { type: 'array', items: { type: 'string', enum: AUDIT_ACTIONS }, minItems: 1, maxItems: MAX_AUDIT_ACTIONS, uniqueItems: true },
  entityType: { type: 'string', pattern: '^[a-z][a-z_]{0,63}$' },
  entityId: uuid,
  courseId: uuid,
} as const;

export const auditLogQuerySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['from', 'to'],
  properties: {
    ...filterProperties,
    limit: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE },
    cursor: { type: 'string', minLength: 1, maxLength: 512 },
  },
  dependencies: { entityId: ['entityType'] },
} as const;

export const auditLogExportQuerySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['from', 'to'],
  properties: filterProperties,
  dependencies: { entityId: ['entityType'] },
} as const;

export type AuditLogQuery = {
  from: string;
  to: string;
  actorId?: string;
  action?: string[];
  entityType?: string;
  entityId?: string;
  courseId?: string;
  limit: number;
  cursor?: string;
};
export type AuditLogExportQuery = Omit<AuditLogQuery, 'limit' | 'cursor'>;

export const auditEntryParamsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: { id: uuid },
} as const;

const entryProperties = {
  id: uuid,
  createdAt: { type: 'string', format: 'date-time' },
  action: { type: 'string' },
  entityType: { type: 'string' },
  entityId: { type: ['string', 'null'] },
  actor: {
    type: ['object', 'null'],
    additionalProperties: false,
    required: ['id', 'name', 'email'],
    properties: { id: uuid, name: { type: 'string' }, email: { type: 'string' } },
  },
  course: {
    type: ['object', 'null'],
    additionalProperties: false,
    required: ['id', 'code', 'title'],
    properties: { id: uuid, code: { type: 'string' }, title: { type: 'string' } },
  },
  ipAddress: { type: ['string', 'null'] },
} as const;
const entryRequired = ['id', 'createdAt', 'action', 'entityType', 'entityId', 'actor', 'course', 'ipAddress'] as const;

export const auditLogPageSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['items', 'nextCursor'],
  properties: {
    items: { type: 'array', items: { type: 'object', additionalProperties: false, required: entryRequired, properties: entryProperties } },
    nextCursor: { type: ['string', 'null'] },
  },
} as const;

/** before/after/context are free-form recorded data (already redacted). */
const recorded = { type: ['object', 'null'], additionalProperties: true } as const;

export const auditEntryDetailSchema = {
  type: 'object',
  additionalProperties: false,
  required: [...entryRequired, 'before', 'after', 'context'],
  properties: { ...entryProperties, before: recorded, after: recorded, context: recorded },
} as const;
