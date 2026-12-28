/** Schemas both live-class platforms use (openapi.yaml mirrors them). */
import { APPLY_FAILURES } from '../integrations/live-class/apply.js';

/** "Apply to upcoming classes" (AP-MEET-06 Teams, AP-REBUILD-01 Google Meet), some at a time: `after` is the previous answer's `next`. */
export const applyInputSchema = { type: 'object', additionalProperties: false, properties: { after: { type: ['string', 'null'], format: 'uuid' } } } as const;
export const applyReportSchema = {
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
