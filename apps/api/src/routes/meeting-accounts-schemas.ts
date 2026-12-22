/** AP-MEET-04 personal meeting accounts: request and response schemas (packages/contract/openapi.yaml mirrors them). */
const connected = { type: 'string', enum: ['google_meet', 'microsoft_teams'] } as const;
const uuid = { type: 'string', format: 'uuid' } as const;
const instant = { type: 'string', format: 'date-time' } as const;

const hostedClassSchema = {
  type: 'object',
  required: ['eventId', 'title', 'startsAt', 'timeZone', 'course'],
  additionalProperties: false,
  properties: {
    eventId: uuid,
    title: { type: 'string' },
    startsAt: instant,
    timeZone: { type: 'string' },
    course: { type: 'object', required: ['id', 'code', 'title'], additionalProperties: false, properties: { id: uuid, code: { type: 'string' }, title: { type: 'string' } } },
  },
} as const;

/** One account as its owner and administrators see it (never a token). */
const accountRequired = ['platform', 'status', 'accountEmail', 'connectedAt', 'recordings', 'upcomingCount', 'upcomingClasses'] as const;
const accountProperties = {
  platform: connected,
  status: { type: 'string', enum: ['connected', 'reconnect_needed'] },
  accountEmail: { type: 'string' },
  connectedAt: instant,
  recordings: { type: 'boolean' },
  upcomingCount: { type: 'integer' },
  upcomingClasses: { type: 'array', items: hostedClassSchema },
} as const;

export const myMeetingAccountSchema = {
  type: 'object',
  required: ['platform', 'canConnect', 'accounts'],
  additionalProperties: false,
  properties: {
    platform: { type: 'string', enum: ['google_meet', 'microsoft_teams', 'zoom', 'other'] },
    canConnect: { type: 'boolean' },
    accounts: { type: 'array', items: { type: 'object', required: accountRequired, additionalProperties: false, properties: accountProperties } },
  },
} as const;

export const meetingAccountConnectSchema = { type: 'object', required: ['authorizationUrl'], additionalProperties: false, properties: { authorizationUrl: { type: 'string' } } } as const;
export const platformParamsSchema = { type: 'object', required: ['platform'], additionalProperties: false, properties: { platform: connected } } as const;
export const meetingAccountRemovedSchema = { type: 'object', required: ['linkOnlyClasses'], additionalProperties: false, properties: { linkOnlyClasses: { type: 'integer' } } } as const;

export const overlapQuerySchema = {
  type: 'object',
  required: ['startsAt', 'endsAt'],
  additionalProperties: false,
  properties: { startsAt: instant, endsAt: instant, eventId: uuid },
} as const;
export const overlapSchema = {
  type: 'object',
  required: ['hostedOn', 'overlaps'],
  additionalProperties: false,
  properties: { hostedOn: { type: ['string', 'null'], enum: ['own', 'shared', 'other', null] }, overlaps: { type: 'boolean' } },
} as const;

export const meetingAccountListSchema = {
  type: 'object',
  required: ['items'],
  additionalProperties: false,
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'person', ...accountRequired],
        additionalProperties: false,
        properties: {
          id: uuid,
          person: { type: 'object', required: ['id', 'name', 'email'], additionalProperties: false, properties: { id: uuid, name: { type: 'string' }, email: { type: 'string' } } },
          ...accountProperties,
        },
      },
    },
  },
} as const;
export const accountParamsSchema = { type: 'object', required: ['accountId'], additionalProperties: false, properties: { accountId: uuid } } as const;
