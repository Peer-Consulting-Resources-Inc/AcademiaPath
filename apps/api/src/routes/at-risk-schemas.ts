/** AP-ANALYTICS-01 request and response schemas of the at-risk students report (strict: no unknown fields). */
import { RISK_LEVELS, RISK_THRESHOLD_RANGES } from '../analytics/at-risk.js';
import { paginationQuerySchema } from '../http/pagination.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const dateTime = { type: 'string', format: 'date-time' } as const;
const nullableDateTime = { type: ['string', 'null'], format: 'date-time' } as const;
const range = (key: keyof typeof RISK_THRESHOLD_RANGES) => ({ type: 'integer', minimum: RISK_THRESHOLD_RANGES[key][0], maximum: RISK_THRESHOLD_RANGES[key][1] }) as const;

export const RISK_SORTS = ['risk', 'name', 'lastActivity', 'completion', 'average', 'missing'] as const;
export type RiskSort = (typeof RISK_SORTS)[number];

const thresholdProperties = {
  lowGradePercent: range('lowGradePercent'),
  minReleasedGrades: range('minReleasedGrades'),
  inactivityDays: range('inactivityDays'),
  paceGapPoints: range('paceGapPoints'),
  missingWorkHigh: range('missingWorkHigh'),
} as const;
const thresholdKeys = ['lowGradePercent', 'minReleasedGrades', 'inactivityDays', 'paceGapPoints', 'missingWorkHigh'] as const;

export const riskThresholdsInputSchema = {
  type: 'object',
  additionalProperties: false,
  required: [...thresholdKeys],
  properties: thresholdProperties,
} as const;

export const riskThresholdsSchema = {
  type: 'object',
  additionalProperties: false,
  required: [...thresholdKeys, 'isDefault', 'updatedAt'],
  properties: { ...thresholdProperties, isDefault: { type: 'boolean' }, updatedAt: nullableDateTime },
} as const;

const listing = {
  level: { type: 'string', enum: [...RISK_LEVELS] },
  sort: { type: 'string', enum: [...RISK_SORTS], default: 'risk' },
  order: { type: 'string', enum: ['asc', 'desc'] },
} as const;

export const atRiskQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: { ...paginationQuerySchema.properties, ...listing },
} as const;

/** AP-FIX-02: `language` words the reasons column (EN default); column headers, levels and signal types are codes. */
export const atRiskExportQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: { ...listing, language: { type: 'string', enum: ['en', 'es'], default: 'en' } },
} as const;

const signal = (type: string, properties: Record<string, object>) => ({
  type: 'object',
  additionalProperties: false,
  required: ['type', 'reason', ...Object.keys(properties)],
  properties: { type: { type: 'string', const: type }, reason: { type: 'string' }, ...properties },
});
const count = { type: 'integer', minimum: 0 } as const;
const percent = { type: 'number', minimum: 0, maximum: 100 } as const;

export const riskSignalSchema = {
  oneOf: [
    signal('missing_work', { missingCount: count, highThreshold: count }),
    signal('low_performance', { averagePercent: percent, thresholdPercent: count, releasedGrades: count, minimumReleasedGrades: count }),
    signal('inactivity', { daysInactive: count, thresholdDays: count, lastActivityAt: nullableDateTime }),
    signal('behind_schedule', { completionPercent: count, expectedPercent: count, gapPoints: count, allowedGapPoints: count }),
  ],
} as const;

export const atRiskStudentSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['student', 'level', 'signals', 'missingAssignments', 'missingCount', 'releasedAverage', 'releasedGrades', 'completionPercent', 'lastActivityAt', 'daysInactive'],
  properties: {
    student: {
      type: 'object',
      required: ['id', 'email', 'givenName', 'familyName'],
      additionalProperties: false,
      properties: { id: uuid, email: { type: 'string' }, givenName: { type: 'string' }, familyName: { type: 'string' } },
    },
    level: { type: 'string', enum: [...RISK_LEVELS] },
    signals: { type: 'array', maxItems: 4, items: riskSignalSchema },
    missingAssignments: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['activityId', 'title', 'deadline'], properties: { activityId: uuid, title: { type: 'string' }, deadline: dateTime } },
    },
    missingCount: count,
    releasedAverage: { type: ['number', 'null'], minimum: 0, maximum: 100 },
    releasedGrades: count,
    completionPercent: { type: ['integer', 'null'], minimum: 0, maximum: 100 },
    lastActivityAt: nullableDateTime,
    daysInactive: count,
  },
} as const;

export const atRiskReportSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['generatedAt', 'course', 'thresholds', 'summary', 'items', 'nextCursor'],
  properties: {
    generatedAt: dateTime,
    course: {
      type: 'object',
      additionalProperties: false,
      required: ['running', 'notRunningReason', 'startsOn', 'endsOn', 'expectedPercent'],
      properties: {
        running: { type: 'boolean' },
        notRunningReason: { type: ['string', 'null'], enum: ['not_published', 'archived', 'not_started', 'ended', null] },
        startsOn: { type: ['string', 'null'], format: 'date' },
        endsOn: { type: ['string', 'null'], format: 'date' },
        expectedPercent: { type: ['integer', 'null'], minimum: 0, maximum: 100 },
      },
    },
    thresholds: riskThresholdsSchema,
    summary: {
      type: 'object',
      additionalProperties: false,
      required: ['high', 'medium', 'none', 'total'],
      properties: { high: count, medium: count, none: count, total: count },
    },
    items: { type: 'array', items: atRiskStudentSchema },
    nextCursor: { type: ['string', 'null'] },
  },
} as const;
