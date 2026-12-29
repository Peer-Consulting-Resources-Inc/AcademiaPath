// JSON schemas mirroring the announcement and calendar operations in packages/contract/openapi.yaml (AP-025).
import { DATE_PATTERN, INSTANT_PATTERN } from '../calendar/time.js';

const uuid = { type: 'string', format: 'uuid' } as const;
const dateTime = { type: 'string', format: 'date-time' } as const;
const nullableDateTime = { type: ['string', 'null'], format: 'date-time' } as const;
const instant = { type: 'string', maxLength: 40, pattern: INSTANT_PATTERN } as const;
const day = { type: 'string', pattern: DATE_PATTERN } as const;
const courseRef = {
  type: ['object', 'null'],
  required: ['id', 'title', 'code'],
  additionalProperties: false,
  properties: { id: uuid, title: { type: 'string' }, code: { type: 'string' } },
} as const;

export const announcementParamsSchema = { type: 'object', required: ['announcementId'], additionalProperties: false, properties: { announcementId: uuid } } as const;
export const eventParamsSchema = { type: 'object', required: ['eventId'], additionalProperties: false, properties: { eventId: uuid } } as const;

const title = { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' } as const;
const body = { type: 'string', minLength: 1, maxLength: 10000, pattern: '\\S' } as const;

export const announcementCreateSchema = {
  type: 'object',
  required: ['title', 'body'],
  additionalProperties: false,
  properties: { title, body, pinned: { type: 'boolean' } },
} as const;

export const announcementUpdateSchema = {
  type: 'object',
  minProperties: 1,
  additionalProperties: false,
  properties: { title, body, pinned: { type: 'boolean' } },
} as const;

export const announcementPublishSchema = {
  type: 'object',
  additionalProperties: false,
  properties: { publishAt: { ...instant, type: ['string', 'null'] } },
} as const;

export const announcementSchema = {
  type: 'object',
  required: ['id', 'scope', 'course', 'title', 'body', 'status', 'pinned', 'publishAt', 'archivedAt', 'read', 'createdAt', 'updatedAt'],
  additionalProperties: false,
  properties: {
    id: uuid,
    scope: { type: 'string', enum: ['course', 'institution'] },
    course: courseRef,
    title: { type: 'string' },
    body: { type: 'string' },
    status: { type: 'string', enum: ['draft', 'scheduled', 'published', 'archived'] },
    pinned: { type: 'boolean' },
    publishAt: nullableDateTime,
    archivedAt: nullableDateTime,
    read: { type: 'boolean' },
    createdAt: dateTime,
    updatedAt: dateTime,
  },
} as const;

export const announcementPageSchema = {
  type: 'object',
  required: ['items', 'nextCursor'],
  additionalProperties: false,
  properties: { items: { type: 'array', items: announcementSchema }, nextCursor: { type: ['string', 'null'] } },
} as const;

export const announcementListQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: ['all', 'draft', 'scheduled', 'published', 'archived'], default: 'all' },
    limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
    cursor: { type: 'string', maxLength: 500 },
  },
} as const;

export const feedQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: { limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 }, cursor: { type: 'string', maxLength: 500 } },
} as const;

export const unreadCountSchema = {
  type: 'object',
  required: ['unreadCount'],
  additionalProperties: false,
  properties: { unreadCount: { type: 'integer', minimum: 0 } },
} as const;

// ---- Calendar ----

const sessionModes = ['live_online', 'asynchronous', 'presentation'] as const;
/** AP-045: teaching session details of a course event (the server checks the link, the units and the activity). */
const sessionInput = {
  type: ['object', 'null'],
  required: ['number', 'deliveryMode'],
  additionalProperties: false,
  properties: {
    number: { type: 'integer', minimum: 1, maximum: 999 },
    deliveryMode: { type: 'string', enum: sessionModes },
    joinUrl: { type: ['string', 'null'], maxLength: 2000 },
    unitIds: { type: 'array', maxItems: 20, uniqueItems: true, items: uuid },
    activityId: { type: ['string', 'null'], format: 'uuid' },
  },
} as const;
// AP-MEET-01 class recordings (links hosted elsewhere) of a teaching session.
const recordingView = {
  type: 'object',
  required: ['id', 'eventId', 'title', 'url', 'host', 'position', 'visibleToStudents', 'createdAt', 'updatedAt'],
  additionalProperties: false,
  properties: {
    id: uuid,
    eventId: uuid,
    title: { type: 'string' },
    url: { type: 'string' },
    host: { type: 'string' },
    position: { type: 'integer', minimum: 0, maximum: 9 },
    /** AP-REBUILD-01: false while an imported recording waits for staff to publish it (students never receive those). */
    visibleToStudents: { type: 'boolean' },
    createdAt: dateTime,
    updatedAt: dateTime,
  },
} as const;
const sessionView = {
  type: ['object', 'null'],
  required: ['number', 'deliveryMode', 'joinUrl', 'units', 'activity', 'recordings', 'googleMeet', 'teamsMeeting', 'platform', 'linkOnly', 'hostEmail'],
  additionalProperties: false,
  properties: {
    number: { type: 'integer' },
    deliveryMode: { type: 'string', enum: sessionModes },
    joinUrl: { type: ['string', 'null'] },
    units: { type: 'array', items: { type: 'object', required: ['id', 'title'], additionalProperties: false, properties: { id: uuid, title: { type: 'string' } } } },
    activity: {
      type: ['object', 'null'],
      required: ['id', 'title', 'type'],
      additionalProperties: false,
      properties: { id: uuid, title: { type: 'string' }, type: { type: 'string' } },
    },
    recordings: { type: 'array', maxItems: 10, items: recordingView },
    /** AP-MEET-02: AcademiaPath created a Google Meet for this session (its link is, or was, the classroom link). */
    googleMeet: { type: 'boolean' },
    /** AP-MEET-03: AcademiaPath created a Microsoft Teams meeting for this session. */
    teamsMeeting: { type: 'boolean' },
    /** AP-MEET-03: the live-class platform the session was created with (null for older sessions). */
    platform: { type: ['string', 'null'], enum: ['google_meet', 'microsoft_teams', 'zoom', 'other', null] },
    /** AP-MEET-04: the account that hosted its meeting was disconnected: nothing is updated or imported (staff only). */
    linkOnly: { type: 'boolean' },
    /** AP-REBUILD-01: the Teams account that starts the meeting as host (staff only; null otherwise). */
    hostEmail: { type: ['string', 'null'] },
  },
} as const;

const eventFields = {
  title,
  description: { type: ['string', 'null'], maxLength: 5000 },
  allDay: { type: 'boolean' },
  startsAt: instant,
  endsAt: instant,
  startDate: day,
  endDate: day,
  timeZone: { type: 'string', minLength: 1, maxLength: 64 },
  status: { type: 'string', enum: ['hidden', 'published'] },
  session: sessionInput,
} as const;

/** Timed events send instants (with offsets); all-day events send dates. The server checks the rest. */
export const eventInputSchema = {
  type: 'object',
  required: ['title', 'allDay', 'status'],
  additionalProperties: false,
  properties: eventFields,
  oneOf: [
    { properties: { allDay: { const: false } }, required: ['startsAt', 'endsAt'], not: { anyOf: [{ required: ['startDate'] }, { required: ['endDate'] }] } },
    { properties: { allDay: { const: true } }, required: ['startDate', 'endDate'], not: { anyOf: [{ required: ['startsAt'] }, { required: ['endsAt'] }] } },
  ],
} as const;

export const eventSchema = {
  type: 'object',
  required: ['id', 'scope', 'course', 'title', 'description', 'allDay', 'startsAt', 'endsAt', 'startDate', 'endDate', 'timeZone', 'status', 'publishedAt', 'cancelledAt', 'session', 'createdAt', 'updatedAt'],
  additionalProperties: false,
  properties: {
    id: uuid,
    scope: { type: 'string', enum: ['course', 'institution'] },
    course: courseRef,
    title: { type: 'string' },
    description: { type: ['string', 'null'] },
    allDay: { type: 'boolean' },
    startsAt: dateTime,
    endsAt: dateTime,
    startDate: { type: ['string', 'null'] },
    endDate: { type: ['string', 'null'] },
    timeZone: { type: 'string' },
    status: { type: 'string', enum: ['hidden', 'published', 'cancelled'] },
    publishedAt: nullableDateTime,
    cancelledAt: nullableDateTime,
    session: sessionView,
    createdAt: dateTime,
    updatedAt: dateTime,
  },
} as const;

const dueDate = {
  type: 'object',
  required: ['activityId', 'course', 'title', 'dueAt', 'lateUntil'],
  additionalProperties: false,
  properties: { activityId: uuid, course: courseRef, title: { type: 'string' }, dueAt: dateTime, lateUntil: nullableDateTime },
} as const;

export const calendarSchema = {
  type: 'object',
  required: ['timeZone', 'from', 'to', 'events', 'dueDates'],
  additionalProperties: false,
  properties: {
    timeZone: { type: 'string' },
    from: dateTime,
    to: dateTime,
    events: { type: 'array', items: eventSchema },
    dueDates: { type: 'array', items: dueDate },
  },
} as const;

export const calendarQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: { from: instant, to: instant, courseId: uuid },
} as const;

export const eventListSchema = {
  type: 'object',
  required: ['items'],
  additionalProperties: false,
  properties: { items: { type: 'array', items: eventSchema } },
} as const;

// ---- AP-MEET-01 class recordings ----

export const recordingParamsSchema = {
  type: 'object',
  required: ['eventId', 'recordingId'],
  additionalProperties: false,
  properties: { eventId: uuid, recordingId: uuid },
} as const;

/** Adding or editing a recording: both fields, nothing else (the position comes from the order). */
export const recordingInputSchema = {
  type: 'object',
  required: ['title', 'url'],
  additionalProperties: false,
  properties: { title, url: { type: 'string', minLength: 1, maxLength: 2000 } },
} as const;

/** Every recording of the session, each once, in the new order. */
export const recordingOrderSchema = {
  type: 'object',
  required: ['recordingIds'],
  additionalProperties: false,
  properties: { recordingIds: { type: 'array', minItems: 1, maxItems: 10, uniqueItems: true, items: uuid } },
} as const;

export const recordingSchema = recordingView;

/** AP-MEET-08: the link the player page plays, or (staff only) why there is none. */
export const recordingPlaybackSchema = {
  type: 'object',
  required: ['url', 'failure'],
  additionalProperties: false,
  properties: { url: { type: ['string', 'null'] }, failure: { type: ['string', 'null'] } },
} as const;

export const recordingVisibilitySchema = {
  type: 'object',
  required: ['visibleToStudents'],
  additionalProperties: false,
  properties: { visibleToStudents: { type: 'boolean' } },
} as const;

export const recordingListSchema = {
  type: 'object',
  required: ['items'],
  additionalProperties: false,
  properties: { items: { type: 'array', maxItems: 10, items: recordingView } },
} as const;

/** AP-MEET-02 "Check for recordings now": what the check found and the session's recordings afterwards. */
export const recordingCheckSchema = {
  type: 'object',
  required: ['result', 'imported', 'items'],
  additionalProperties: false,
  properties: {
    result: { type: 'string', enum: ['checked', 'not_ended', 'window_closed'] },
    imported: { type: 'integer', minimum: 0, maximum: 10 },
    items: { type: 'array', maxItems: 10, items: recordingView },
  },
} as const;

const unitRef = { type: 'object', required: ['id', 'title'], additionalProperties: false, properties: { id: uuid, title: { type: 'string' } } } as const;

/** The course's Class recordings page: the sessions the caller may see that have recordings, in session order. */
export const courseRecordingsSchema = {
  type: 'object',
  required: ['items'],
  additionalProperties: false,
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['eventId', 'number', 'deliveryMode', 'title', 'status', 'allDay', 'startsAt', 'endsAt', 'startDate', 'endDate', 'timeZone', 'units', 'recordings'],
        additionalProperties: false,
        properties: {
          eventId: uuid,
          number: { type: 'integer' },
          deliveryMode: { type: 'string', enum: sessionModes },
          title: { type: 'string' },
          status: { type: 'string', enum: ['hidden', 'published', 'cancelled'] },
          allDay: { type: 'boolean' },
          startsAt: dateTime,
          endsAt: dateTime,
          startDate: { type: ['string', 'null'] },
          endDate: { type: ['string', 'null'] },
          timeZone: { type: 'string' },
          units: { type: 'array', items: unitRef },
          recordings: { type: 'array', minItems: 1, maxItems: 10, items: recordingView },
        },
      },
    },
  },
} as const;
