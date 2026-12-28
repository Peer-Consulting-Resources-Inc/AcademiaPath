/**
 * AP-MEET-03: Google Meet behind the live-class provider boundary, unchanged (AP-MEET-02): the same routes, scopes,
 * tokens, audit records and behaviour. A Meet space has no title or times, so a class's changes and cancellation leave
 * it as it is (as before); its recordings are imported on page loads by anyone who can see the class, or by "Check for
 * recordings now". AP-MAIL-01 email stays on this Google connection.
 */
import { eq, inArray } from 'drizzle-orm';
import { recordAudit } from '../../audit.js';
import { calendarEventMeetSpaces } from '../../db/schema/index.js';
import { ApiProblem } from '../../http/errors.js';
import { accountForNewMeeting, recordHost } from '../live-class/accounts.js';
import type { LiveClassProvider } from '../live-class/provider.js';
import { canAutoRecord, completeAuthorization, completePersonalAuthorization, disconnect, forgetPersonalAccount, loadConnection, requireMeetConfig, startAuthorization, statusOf, withAccessToken } from './connection.js';
import { createSpace } from './google.js';
import { meetOptions } from './options.js';
import { checkNow, importOnVisit } from './recordings-import.js';

const cancelledConflict = () => new ApiProblem(409, 'EVENT_CANCELLED', 'This event is cancelled and can no longer change.');

export const googleMeetProvider: LiveClassProvider = {
  platform: 'google_meet',

  status: async (ctx) => statusOf(ctx, ctx.config.googleMeet ? await loadConnection(ctx) : null),

  startAuthorization: (ctx, who, personal) => startAuthorization(ctx, who, personal),

  async completeAuthorization(ctx, who, query) {
    const outcome = await completeAuthorization(ctx, who, query);
    if (outcome.result !== 'connected' || !outcome.connection) return { result: outcome.result, audit: null };
    const connection = outcome.connection;
    return {
      result: outcome.result,
      audit: {
        before: outcome.replaced ? { accountEmail: outcome.replaced.accountEmail, status: outcome.replaced.status } : null,
        after: { accountEmail: connection.accountEmail, scopes: connection.scopes, autoRecording: canAutoRecord(connection) },
      },
    };
  },

  async disconnect(ctx) {
    const { removed, revokedAtGoogle } = await disconnect(ctx);
    return {
      response: { revokedAtGoogle },
      audit: removed ? { before: { accountEmail: removed.accountEmail, status: removed.status }, after: { revokedAtGoogle } } : null,
    };
  },

  completePersonal: (ctx, who, query) => completePersonalAuthorization(ctx, who, query),
  forgetPersonal: async (ctx, removed) => void (await forgetPersonalAccount(ctx, removed)),
  // A Meet's conferences and recordings are read with the permission that creates it.
  recordingsAllowed: () => true,

  async meetingsOf(reader, eventIds) {
    if (!eventIds.length) return new Set();
    const rows = await reader.select({ eventId: calendarEventMeetSpaces.eventId }).from(calendarEventMeetSpaces).where(inArray(calendarEventMeetSpaces.eventId, [...eventIds]));
    return new Set(rows.map((row) => row.eventId));
  },

  /**
   * AP-MEET-02: creates a Google Meet for a live online teaching session (one Meet space) and makes its meeting URI the
   * classroom link. A manual link is never replaced; asking again returns the same meeting without creating another.
   * AP-MEET-04: on the person's own account when they connected one; the class remembers which account hosts it.
   */
  async createMeeting(ctx, tx, row, by) {
    const meet = requireMeetConfig(ctx);
    if (row.status === 'cancelled') throw cancelledConflict();
    if (row.scope !== 'course' || row.sessionMode !== 'live_online') {
      throw new ApiProblem(422, 'MEET_SESSION_REQUIRED', 'Google Meet can only be created for live online teaching sessions.');
    }
    const [existing] = await tx.select().from(calendarEventMeetSpaces).where(eq(calendarEventMeetSpaces.eventId, row.id));
    if (existing && row.joinUrl === existing.meetingUri) return null;
    if (row.joinUrl) throw new ApiProblem(409, 'MEET_JOIN_LINK_EXISTS', 'This session already has a classroom link. Remove it first to create a Google Meet.');
    if (existing) return { joinUrl: existing.meetingUri };
    const account = await accountForNewMeeting(tx, by.userId, 'google_meet');
    // AP-REBUILD-01: it records by itself while the setting is on and the account allowed it.
    const { recordAutomatically } = await meetOptions(tx);
    const space = await withAccessToken(
      ctx,
      'creating a meeting space',
      (token, used) => {
        const autoRecording = recordAutomatically && canAutoRecord(used);
        return createSpace(meet, token, { accessType: meet.accessType, autoRecording }).then((created) => ({ ...created, autoRecording, subject: used.accountSubject }));
      },
      account,
    );
    await tx.insert(calendarEventMeetSpaces).values({
      eventId: row.id,
      courseId: row.courseId!,
      spaceName: space.name,
      meetingUri: space.meetingUri,
      accessType: meet.accessType,
      autoRecording: space.autoRecording,
      createdByUserId: by.userId,
      createdAt: by.at,
    });
    await recordHost(tx, row, 'google_meet', account, space.subject);
    await recordAudit(tx, by.request, {
      action: 'google_meet.space_created',
      entityType: 'calendar_event',
      entityId: row.id,
      before: null,
      after: { accessType: meet.accessType, autoRecording: space.autoRecording, ...(account.kind === 'personal' ? { ownAccount: true } : {}) },
    });
    return { joinUrl: space.meetingUri };
  },

  // A Meet space has no title or times and stays usable: nothing to follow (unchanged from AP-MEET-02).
  updateMeeting: async () => undefined,
  cancelMeeting: async () => undefined,

  importRecordingsOnVisit: (ctx, events) => importOnVisit(ctx, events),

  checkRecordingsNow: (ctx, event) => checkNow(ctx, event),
};
