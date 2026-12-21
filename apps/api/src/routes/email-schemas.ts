/** AP-MAIL-01 email notifications (administrators): request and response schemas (packages/contract/openapi.yaml mirrors them). */

/** Not granted (no connected account that may send email), off (granted, switch off) or on. */
export const emailIntegrationSchema = {
  type: 'object',
  required: ['status', 'senderEmail', 'waiting', 'failed'],
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['not_granted', 'off', 'on'] },
    senderEmail: { type: ['string', 'null'] },
    waiting: { type: 'integer', minimum: 0 },
    failed: { type: 'integer', minimum: 0 },
  },
} as const;

/** AP-MAIL-02: the account email goes out from and the accounts that can send (connected, send permission granted). */
export const emailSenderSchema = {
  type: 'object',
  required: ['sender', 'choices'],
  additionalProperties: false,
  properties: {
    sender: { type: ['string', 'null'], enum: ['google', 'microsoft', null] },
    choices: {
      type: 'array',
      maxItems: 2,
      items: {
        type: 'object',
        required: ['sender', 'accountEmail'],
        additionalProperties: false,
        properties: { sender: { type: 'string', enum: ['google', 'microsoft'] }, accountEmail: { type: 'string' } },
      },
    },
  },
} as const;

export const emailSenderChoiceSchema = {
  type: 'object',
  required: ['sender'],
  additionalProperties: false,
  properties: { sender: { type: 'string', enum: ['google', 'microsoft'] } },
} as const;

export const emailSwitchSchema = {
  type: 'object',
  required: ['enabled'],
  additionalProperties: false,
  properties: { enabled: { type: 'boolean' } },
} as const;

export const emailTestResultSchema = {
  type: 'object',
  required: ['sentTo'],
  additionalProperties: false,
  properties: { sentTo: { type: 'string' } },
} as const;

export const emailSendResultSchema = {
  type: 'object',
  required: ['sent', 'failed', 'waiting'],
  additionalProperties: false,
  properties: {
    sent: { type: 'integer', minimum: 0 },
    failed: { type: 'integer', minimum: 0 },
    waiting: { type: 'integer', minimum: 0 },
  },
} as const;
