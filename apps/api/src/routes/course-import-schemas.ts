import { codeSchema } from './course-schemas.js';

// JSON schemas mirroring the AP-038B course import endpoints in packages/contract/openapi.yaml.

const uuid = { type: 'string', format: 'uuid' } as const;

/**
 * AP-P1-CLOSE: the preview request body. A package object with only the top-level fields of format version 1, each of
 * the JSON type the exporter writes (none is required: a missing field is explained in the preview). Their content
 * (supported format and version, every nested field, the content hash) is still checked by analyzePackage, which
 * reports unknown nested fields and ignores them. Must stay in sync with CoursePackageUpload in openapi.yaml.
 */
export const coursePackageBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    format: { type: 'string' },
    formatVersion: { type: 'integer' },
    exportedAt: { type: 'string' },
    contentHash: { type: 'string' },
    source: { type: 'object' },
    course: { type: 'object' },
    assets: { type: 'array' },
    warnings: { type: 'array' },
    excludedData: { type: 'array' },
    counts: { type: 'object' },
  },
} as const;

type TopLevelType = (typeof coursePackageBodySchema.properties)[keyof typeof coursePackageBodySchema.properties]['type'];
const hasType: Record<TopLevelType, (value: unknown) => boolean> = {
  string: (value) => typeof value === 'string',
  integer: (value) => Number.isInteger(value),
  object: (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
  array: (value) => Array.isArray(value),
};
type SchemaError = { keyword: string; instancePath: string; schemaPath: string; params: Record<string, unknown>; message: string };

/**
 * Checks a body against coursePackageBodySchema exactly as sent. Fastify's default validator coerces types (it would
 * turn "1" into 1, or a string into a one-item array), which would change the package before it is analysed. Failures
 * use the schema validator's error shape, so they become the usual 400 VALIDATION_ERROR with field errors; an unknown
 * field is reported once, on the body.
 */
export function coursePackageBodyValidator() {
  const { properties } = coursePackageBodySchema;
  const validate = Object.assign(
    (data: unknown): boolean => {
      const errors: SchemaError[] = [];
      if (!hasType.object(data)) {
        errors.push({ keyword: 'type', instancePath: '', schemaPath: '#/type', params: { type: 'object' }, message: 'must be object' });
      } else {
        const body = data as Record<string, unknown>;
        if (Object.keys(body).some((key) => !Object.hasOwn(properties, key))) {
          errors.push({ keyword: 'additionalProperties', instancePath: '', schemaPath: '#/additionalProperties', params: {}, message: 'must NOT have additional properties' });
        }
        for (const [name, { type }] of Object.entries(properties)) {
          if (Object.hasOwn(body, name) && !hasType[type](body[name])) {
            errors.push({ keyword: 'type', instancePath: `/${name}`, schemaPath: `#/properties/${name}/type`, params: { type }, message: `must be ${type}` });
          }
        }
      }
      validate.errors = errors.length > 0 ? errors : null;
      return errors.length === 0;
    },
    { errors: null as SchemaError[] | null },
  );
  return validate;
}
const nullableString = { type: ['string', 'null'] } as const;
const issue = {
  type: 'object',
  required: ['path', 'code', 'message'],
  additionalProperties: false,
  properties: { path: { type: 'string' }, code: { type: 'string' }, message: { type: 'string' } },
} as const;
export const skippedActivitySchema = {
  type: 'object',
  required: ['key', 'unitKey', 'type', 'title', 'reason'],
  additionalProperties: false,
  properties: {
    key: { type: 'string' },
    unitKey: { type: 'string' },
    type: { type: 'string' },
    title: { type: 'string' },
    reason: { type: 'string', enum: ['DOCUMENT_NOT_BUNDLED', 'UNSUPPORTED_ACTIVITY_TYPE'] },
  },
} as const;

export const importCountsSchema = {
  type: 'object',
  required: ['units', 'folders', 'activities', 'activitiesByType', 'questions', 'importableActivities', 'skippedActivities', 'assignments'],
  additionalProperties: false,
  properties: {
    units: { type: 'integer' },
    folders: { type: 'integer' },
    activities: { type: 'integer' },
    activitiesByType: { type: 'object', additionalProperties: { type: 'integer' } },
    questions: { type: 'integer' },
    importableActivities: { type: 'integer' },
    skippedActivities: { type: 'integer' },
    assignments: { type: 'integer' },
  },
} as const;

export const importPreviewSchema = {
  type: 'object',
  required: [
    'valid',
    'format',
    'formatVersion',
    'supportedFormatVersion',
    'contentHash',
    'hashVerified',
    'source',
    'counts',
    'documents',
    'skipped',
    'unsupportedFields',
    'unsupportedFieldCount',
    'errors',
    'errorCount',
    'packageWarnings',
    'requiresAcknowledgement',
    'requiresDueDate',
  ],
  additionalProperties: false,
  properties: {
    valid: { type: 'boolean' },
    format: nullableString,
    formatVersion: { type: ['integer', 'null'] },
    supportedFormatVersion: { type: 'integer' },
    contentHash: nullableString,
    hashVerified: { type: 'boolean' },
    source: {
      type: 'object',
      required: ['title', 'description', 'courseCode', 'courseStatus', 'exportedAt'],
      additionalProperties: false,
      properties: { title: nullableString, description: nullableString, courseCode: nullableString, courseStatus: nullableString, exportedAt: nullableString },
    },
    counts: importCountsSchema,
    documents: {
      type: 'array',
      items: {
        type: 'object',
        required: ['assetKey', 'fileName', 'format', 'byteSize', 'sha256', 'availability', 'activityKeys'],
        additionalProperties: false,
        properties: {
          assetKey: { type: 'string' },
          fileName: { type: 'string' },
          format: { type: 'string' },
          byteSize: { type: 'integer' },
          sha256: { type: 'string' },
          availability: { type: 'string', enum: ['not_bundled', 'missing_at_source'] },
          activityKeys: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    skipped: { type: 'array', items: skippedActivitySchema },
    unsupportedFields: { type: 'array', items: { type: 'string' } },
    unsupportedFieldCount: { type: 'integer' },
    errors: { type: 'array', items: issue },
    errorCount: { type: 'integer' },
    packageWarnings: {
      type: 'array',
      items: { type: 'object', required: ['code', 'target'], additionalProperties: false, properties: { code: { type: 'string' }, target: { type: 'string' } } },
    },
    requiresAcknowledgement: { type: 'boolean' },
    requiresDueDate: { type: 'boolean' },
  },
} as const;

export const importCreateSchema = {
  type: 'object',
  required: ['package', 'programId', 'termId', 'code'],
  additionalProperties: false,
  properties: {
    package: { type: 'object' },
    programId: uuid,
    termId: uuid,
    code: codeSchema,
    title: { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' },
    versionPreference: { type: 'string', enum: ['approved', 'working'], default: 'approved' },
    acknowledgeSkipped: { type: 'boolean', default: false },
    assignmentDueAt: { type: 'string', format: 'date-time' },
  },
} as const;

export const importResultSchema = {
  type: 'object',
  required: ['course', 'created', 'skipped', 'contentHash'],
  additionalProperties: false,
  properties: {
    course: {
      type: 'object',
      required: ['id', 'code', 'title', 'status', 'programId', 'termId'],
      additionalProperties: false,
      properties: { id: uuid, code: { type: 'string' }, title: { type: 'string' }, status: { type: 'string', enum: ['draft'] }, programId: uuid, termId: uuid },
    },
    created: {
      type: 'object',
      required: ['units', 'folders', 'prerequisites', 'activities', 'questions'],
      additionalProperties: false,
      properties: { units: { type: 'integer' }, folders: { type: 'integer' }, prerequisites: { type: 'integer' }, activities: { type: 'integer' }, questions: { type: 'integer' } },
    },
    skipped: { type: 'array', items: skippedActivitySchema },
    contentHash: { type: 'string' },
  },
} as const;
