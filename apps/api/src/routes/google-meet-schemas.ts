/** AP-MEET-02 Google Meet integration: request and response schemas (packages/contract/openapi.yaml mirrors them). */
const meetStatus = { type: 'string', enum: ['not_configured', 'disconnected', 'connected', 'reconnect_needed'] } as const;

/** Administrators: the connection as it stands (never a token). */
export const meetIntegrationSchema = {
  type: 'object',
  required: ['status', 'accountEmail', 'connectedAt', 'autoRecording', 'recordAutomatically', 'accessType', 'redirectUris'],
  additionalProperties: false,
  properties: {
    status: meetStatus,
    accountEmail: { type: ['string', 'null'] },
    connectedAt: { type: ['string', 'null'], format: 'date-time' },
    /** Whether the connected account allowed automatic recording. */
    autoRecording: { type: 'boolean' },
    recordAutomatically: { type: 'boolean' },
    accessType: { type: ['string', 'null'], enum: ['OPEN', 'TRUSTED', 'RESTRICTED', null] },
    redirectUris: { type: 'array', items: { type: 'string' } },
  },
} as const;

/** AP-REBUILD-01: whether classes record by themselves (where the account allowed it). */
export const meetOptionsSchema = {
  type: 'object',
  required: ['recordAutomatically'],
  additionalProperties: false,
  properties: { recordAutomatically: { type: 'boolean' } },
} as const;

/** Every signed-in person: whether meetings can be created (no account details). */
export const meetAvailabilitySchema = {
  type: 'object',
  required: ['status'],
  additionalProperties: false,
  properties: { status: meetStatus },
} as const;

export const meetConnectSchema = {
  type: 'object',
  required: ['authorizationUrl'],
  additionalProperties: false,
  properties: { authorizationUrl: { type: 'string' } },
} as const;

export const meetDisconnectSchema = {
  type: 'object',
  required: ['revokedAtGoogle'],
  additionalProperties: false,
  properties: { revokedAtGoogle: { type: 'boolean' } },
} as const;
