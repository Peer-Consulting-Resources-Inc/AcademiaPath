/** AP-MEET-03 Microsoft Teams integration and live-class platform: request and response schemas (openapi.yaml mirrors them). */
import { LOBBY_BYPASS, PRESENTERS } from '../integrations/microsoft-teams/graph.js';
import { RECORDINGS_VISIBILITY } from '../integrations/live-class/provider.js';

const teamsStatus = { type: 'string', enum: ['not_configured', 'disconnected', 'connected', 'reconnect_needed'] } as const;
const platform = { type: 'string', enum: ['google_meet', 'microsoft_teams', 'zoom', 'other'] } as const;

/** AP-MEET-06: who skips the lobby and who can present in new Teams meetings; AP-REBUILD-01: whether they record by themselves. */
export const teamsMeetingOptionsSchema = {
  type: 'object',
  required: ['lobbyBypass', 'presenters', 'recordAutomatically'],
  additionalProperties: false,
  properties: { lobbyBypass: { type: 'string', enum: [...LOBBY_BYPASS] }, presenters: { type: 'string', enum: [...PRESENTERS] }, recordAutomatically: { type: 'boolean' } },
} as const;

export const teamsCheckSchema = { type: 'object', required: ['result'], additionalProperties: false, properties: { result: { type: 'string', enum: ['working', 'reconnect_needed'] } } } as const;

/** Administrators: the connection as it stands (never a token). */
export const teamsIntegrationSchema = {
  type: 'object',
  required: ['status', 'accountEmail', 'connectedAt', 'recordings', 'recordingFiles', 'tenantId', 'redirectUris', 'meetingOptions'],
  additionalProperties: false,
  properties: {
    status: teamsStatus,
    accountEmail: { type: ['string', 'null'] },
    connectedAt: { type: ['string', 'null'], format: 'date-time' },
    recordings: { type: 'boolean' },
    recordingFiles: { type: 'boolean' },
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

/** AP-REBUILD-01: how imported class recordings reach students. */
export const recordingsVisibilitySchema = {
  type: 'object',
  required: ['visibility'],
  additionalProperties: false,
  properties: { visibility: { type: 'string', enum: [...RECORDINGS_VISIBILITY] } },
} as const;
