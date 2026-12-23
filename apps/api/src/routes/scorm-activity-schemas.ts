import { GRADING_METHODS } from '../scorm/activity.js';

// AP-SCORM-02: JSON schemas mirroring the SCORM activity endpoints in packages/contract/openapi.yaml.

const uuid = { type: 'string', format: 'uuid' } as const;
const text = { type: 'string' } as const;
const nullableText = { type: ['string', 'null'] } as const;
const integer = { type: 'integer' } as const;
const dateTime = { type: 'string', format: 'date-time' } as const;
const nullableDateTime = { type: ['string', 'null'], format: 'date-time' } as const;
const strict = <T extends Record<string, unknown>>(properties: T) => ({ type: 'object', required: Object.keys(properties), additionalProperties: false, properties }) as const;
const list = <T>(items: T) => ({ type: 'array', items }) as const;
/** Package identifiers may hold any characters; they are only compared. */
const itemId = { type: 'string', minLength: 1, maxLength: 1000 } as const;

export const scormIntegrationSchema = strict({ enabled: { type: 'boolean' }, updatedAt: nullableDateTime });
export const scormSwitchSchema = strict({ enabled: { type: 'boolean' } });
export const scormAvailabilitySchema = strict({ available: { type: 'boolean' } });

/** What a student sees of an item or attempt: pass, fail and scores wait for the grade's release. */
const studentStatus = { type: 'string', enum: ['not_started', 'in_progress', 'completed'] } as const;

export const scormOverviewSchema = strict({
  activityId: uuid,
  courseId: uuid,
  standard: { type: 'string', enum: ['scorm_1_2', 'scorm_2004'] },
  sequencing: { type: 'boolean' },
  gradingMethod: { type: 'string', enum: GRADING_METHODS },
  viewer: { type: 'string', enum: ['student', 'staff'] },
  items: list(strict({ id: text, title: nullableText, status: { type: ['string', 'null'], enum: [...studentStatus.enum, null] } })),
  attempt: {
    type: ['object', 'null'],
    required: ['number', 'status', 'startedAt', 'lastOpenedAt', 'completedAt'],
    additionalProperties: false,
    properties: { number: integer, status: studentStatus, startedAt: dateTime, lastOpenedAt: dateTime, completedAt: nullableDateTime },
  },
  canStartNewAttempt: { type: 'boolean' },
});

export const scormLaunchInputSchema = { type: 'object', additionalProperties: false, properties: { itemId, newAttempt: { type: 'boolean' } } } as const;

export const scormLaunchSchema = strict({
  launchId: uuid,
  token: text,
  contentUrl: text,
  mode: { type: 'string', enum: ['normal', 'review', 'browse'] },
  item: strict({ id: text, title: nullableText }),
  attemptNumber: { type: ['integer', 'null'] },
  expiresAt: dateTime,
  elements: { type: 'object', additionalProperties: { type: 'string' } },
});

export const scormLaunchParamsSchema = strict({ id: uuid, activityId: uuid, launchId: uuid });
export const scormReportParamsSchema = strict({ id: uuid, activityId: uuid, userId: uuid });

export const scormSaveInputSchema = strict({
  values: { type: 'array', maxItems: 5000, items: strict({ element: { type: 'string', minLength: 1, maxLength: 255 }, value: { type: 'string', maxLength: 64_000 } }) },
  finish: { type: 'boolean' },
});
export const scormSaveResultSchema = strict({
  rejected: list(strict({ element: text, errorCode: text })),
  itemStatus: studentStatus,
  attemptStatus: studentStatus,
});

const student = strict({ id: uuid, email: text, givenName: text, familyName: text });
export const scormReportSchema = strict({
  gradingMethod: { type: 'string', enum: GRADING_METHODS },
  items: list(
    strict({
      student,
      status: { type: 'string', enum: ['not_started', 'in_progress', 'completed', 'passed', 'failed'] },
      scorePercent: { type: ['integer', 'null'] },
      grade20: { type: ['number', 'null'] },
      totalSeconds: integer,
      attempts: integer,
      lastOpenedAt: nullableDateTime,
    }),
  ),
  nextCursor: nullableText,
});
export const scormResetResultSchema = strict({ userId: uuid, attemptNumber: integer, resetAt: dateTime });
