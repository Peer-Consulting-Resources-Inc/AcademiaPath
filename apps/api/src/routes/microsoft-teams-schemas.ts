/** AP-MEET-03 Microsoft Teams integration and live-class platform: request and response schemas (openapi.yaml mirrors them). */
const teamsStatus = { type: 'string', enum: ['not_configured', 'disconnected', 'connected', 'reconnect_needed'] } as const;
const platform = { type: 'string', enum: ['google_meet', 'microsoft_teams', 'zoom', 'other'] } as const;

/** Administrators: the connection as it stands (never a token). */
export const teamsIntegrationSchema = {
  type: 'object',
  required: ['status', 'accountEmail', 'connectedAt', 'recordings', 'tenantId', 'redirectUris'],
  additionalProperties: false,
  properties: {
    status: teamsStatus,
    accountEmail: { type: ['string', 'null'] },
    connectedAt: { type: ['string', 'null'], format: 'date-time' },
    recordings: { type: 'boolean' },
    tenantId: { type: ['string', 'null'] },
    redirectUris: { type: 'array', items: { type: 'string' } },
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
