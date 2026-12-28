/** AP-MEET-03 Microsoft Teams integration and live-class platform: request and response schemas (openapi.yaml mirrors them). */
import { LOBBY_BYPASS, PRESENTERS } from '../integrations/microsoft-teams/graph.js';
import { APPLY_FAILURES } from '../integrations/microsoft-teams/options.js';

const teamsStatus = { type: 'string', enum: ['not_configured', 'disconnected', 'connected', 'reconnect_needed'] } as const;
const platform = { type: 'string', enum: ['google_meet', 'microsoft_teams', 'zoom', 'other'] } as const;

/** AP-MEET-06: who skips the lobby and who can present in new Teams meetings. */
export const teamsMeetingOptionsSchema = {
  type: 'object',
  required: ['lobbyBypass', 'presenters'],
  additionalProperties: false,
  properties: { lobbyBypass: { type: 'string', enum: [...LOBBY_BYPASS] }, presenters: { type: 'string', enum: [...PRESENTERS] } },
} as const;

/** AP-MEET-06 "Apply to upcoming classes", some at a time: `after` is the previous answer's `next`. */
export const teamsApplyInputSchema = { type: 'object', additionalProperties: false, properties: { after: { type: ['string', 'null'], format: 'uuid' } } } as const;
export const teamsApplySchema = {
  type: 'object',
  required: ['updated', 'failed', 'next'],
  additionalProperties: false,
  properties: {
    updated: { type: 'integer' },
    failed: {
      type: 'array',
      items: {
        type: 'object',
        required: ['eventId', 'title', 'startsAt', 'timeZone', 'course', 'reason'],
        additionalProperties: false,
        properties: {
          eventId: { type: 'string', format: 'uuid' },
          title: { type: 'string' },
          startsAt: { type: 'string', format: 'date-time' },
          timeZone: { type: 'string' },
          course: {
            type: 'object',
            required: ['id', 'code', 'title'],
            additionalProperties: false,
            properties: { id: { type: 'string', format: 'uuid' }, code: { type: 'string' }, title: { type: 'string' } },
          },
          reason: { type: 'string', enum: [...APPLY_FAILURES] },
        },
      },
    },
    next: { type: ['string', 'null'], format: 'uuid' },
  },
} as const;

export const teamsCheckSchema = { type: 'object', required: ['result'], additionalProperties: false, properties: { result: { type: 'string', enum: ['working', 'reconnect_needed'] } } } as const;

/** Administrators: the connection as it stands (never a token). */
export const teamsIntegrationSchema = {
  type: 'object',
  required: ['status', 'accountEmail', 'connectedAt', 'recordings', 'tenantId', 'redirectUris', 'meetingOptions'],
  additionalProperties: false,
  properties: {
    status: teamsStatus,
    accountEmail: { type: ['string', 'null'] },
    connectedAt: { type: ['string', 'null'], format: 'date-time' },
    recordings: { type: 'boolean' },
    tenantId: { type: ['string', 'null'] },
    redirectUris: { type: 'array', items: { type: 'string' } },
    meetingOptions: teamsMeetingOptionsSchema,
  },
} as const;

export const teamsAvailabilitySchema = { type: 'object', required: ['status'], additionalProperties: false, properties: { status: teamsStatus } } as const;

export const teamsConnectSchema = { type: 'object', required: ['authorizationUrl'], additionalProperties: false, properties: { authorizationUrl: { type: 'string' } } } as const;

export const teamsDisconnectSchema = { type: 'object', required: ['disconnected'], additionalProperties: false, properties: { disconnected: { type: 'boolean' } } } as const;

export const livePlatformSchema = {
  type: 'object',
  required: ['platform', 'choices'],
  additionalProperties: false,
  properties: {
    platform,
    choices: {
      type: 'array',
      items: { type: 'object', required: ['platform', 'available'], additionalProperties: false, properties: { platform, available: { type: 'boolean' } } },
    },
  },
} as const;

export const livePlatformInputSchema = { type: 'object', required: ['platform'], additionalProperties: false, properties: { platform } } as const;
