/** AP-REBUILD-01 content review setting and module documents: request and response schemas (openapi.yaml mirrors them). */
const uuid = { type: 'string', format: 'uuid' } as const;
const dateTime = { type: 'string', format: 'date-time' } as const;
const count = { type: 'integer', minimum: 0 } as const;

export const contentReviewSchema = { type: 'object', required: ['required'], additionalProperties: false, properties: { required: { type: 'boolean' } } } as const;

const failure = {
  type: 'object',
  required: ['code', 'message'],
  additionalProperties: false,
  properties: { code: { type: 'string' }, message: { type: 'string' } },
} as const;

const moduleDocument = {
  type: 'object',
  required: ['activityId', 'title', 'fileName', 'uploadedAt', 'state', 'pendingChanges', 'failure', 'visibleToStudents', 'hiddenBecause', 'counts'],
  additionalProperties: false,
  properties: {
    activityId: uuid,
    title: { type: 'string' },
    fileName: { type: 'string' },
    uploadedAt: dateTime,
    state: { type: 'string', enum: ['published', 'draft', 'in_review', 'failed', 'none'] },
    pendingChanges: { type: 'boolean' },
    failure: { anyOf: [failure, { type: 'null' }] },
    visibleToStudents: { type: 'boolean' },
    hiddenBecause: { type: ['string', 'null'], enum: ['section_hidden', 'document_hidden', null] },
    counts: {
      anyOf: [
        { type: 'object', required: ['sections', 'terms', 'flashcards', 'questions'], additionalProperties: false, properties: { sections: count, terms: count, flashcards: count, questions: count } },
        { type: 'null' },
      ],
    },
  },
} as const;

export const moduleDocumentListSchema = {
  type: 'object',
  required: ['items'],
  additionalProperties: false,
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['sectionId', 'main', 'refusedUpload'],
        additionalProperties: false,
        properties: {
          sectionId: uuid,
          main: moduleDocument,
          refusedUpload: {
            anyOf: [
              {
                type: 'object',
                required: ['activityId', 'title', 'fileName', 'uploadedAt', 'failure'],
                additionalProperties: false,
                properties: { activityId: uuid, title: { type: 'string' }, fileName: { type: 'string' }, uploadedAt: dateTime, failure },
              },
              { type: 'null' },
            ],
          },
        },
      },
    },
  },
} as const;
