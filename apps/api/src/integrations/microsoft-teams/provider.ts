/**
 * AP-MEET-03: Microsoft Teams behind the live-class provider boundary. A live online class gets a Teams online meeting
 * created through Microsoft Graph as the connected account, with the class's title and times; its join link becomes the
 * classroom link. When the class's title or times change the meeting follows, and when the class is cancelled (or
 * deleted) the meeting is deleted at Microsoft. If Microsoft fails, nothing changes here (502) and the person can try
 * again; if the account is no longer connected (or another account was connected since), the class still changes here
 * and the meeting is left as it is. AP-MEET-04: every call uses the account that hosts the class (a person's own or the
 * institution's); a class whose own account was disconnected is link-only. Recordings: see recordings.ts. AP-MEET-06: a new
 * meeting gets the institution's lobby and presenter settings (options.ts); following the class never changes them.
 */
import { eq, inArray } from 'drizzle-orm';
import { recordAudit } from '../../audit.js';
import { calendarEventTeamsMeetings } from '../../db/schema/index.js';
import { ApiProblem } from '../../http/errors.js';
import { accountForNewMeeting, hostOf, recordHost } from '../live-class/accounts.js';
import type { EventRecord, LiveClassProvider, LiveContext, Transaction } from '../live-class/provider.js';
import {
  completePersonalTeamsAuthorization,
  completeTeamsAuthorization,
  disconnectTeams,
  loadTeamsAccount,
  loadTeamsConnection,
  requireTeamsConfig,
  startTeamsAuthorization,
  teamsRecordingsGranted,
  teamsStatusOf,
  withTeamsToken,
} from './connection.js';
import { createOnlineMeeting, deleteOnlineMeeting, MicrosoftRequestError, updateOnlineMeeting } from './graph.js';
import { meetingOptions } from './options.js';
import { checkTeamsNow, importTeamsOnVisit } from './recordings.js';

const cancelledConflict = () => new ApiProblem(409, 'EVENT_CANCELLED', 'This event is cancelled and can no longer change.');
const details = (event: EventRecord) => ({ subject: event.title, start: event.startsAt, end: event.endsAt });

/** The class's meeting and the account that hosts it, when Teams can still manage it (configured, connected, not deleted at Microsoft). */
async function manageable(ctx: LiveContext, tx: Transaction, event: EventRecord) {
  if (!ctx.config.microsoftTeams) return null;
  const [meeting] = await tx.select().from(calendarEventTeamsMeetings).where(eq(calendarEventTeamsMeetings.eventId, event.id));
  if (!meeting || meeting.cancelledAt) return null;
  const host = await hostOf(tx, event.id);
  const account = host.kind === 'link_only' ? null : await loadTeamsAccount(ctx, host);
  if (host.kind === 'link_only' || account?.status !== 'connected') {
    ctx.log.warn({ microsoftTeams: { step: 'meeting follow-up', eventId: event.id, connected: false } }, 'Microsoft Teams: the meeting was left as it is (no connected account)');
    return null;
  }
  return { meeting, host };
}

/** A meeting another account created (or already deleted) answers 404: it is left as it is. */
async function tolerateGone(ctx: LiveContext, eventId: string, run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof MicrosoftRequestError && error.kind === 'not_found')) throw error;
    ctx.log.warn({ microsoftTeams: { step: 'meeting follow-up', eventId, ...error.details } }, 'Microsoft Teams: the meeting no longer exists for the connected account');
  }
}

export const microsoftTeamsProvider: LiveClassProvider = {
  platform: 'microsoft_teams',

  status: async (ctx) => teamsStatusOf(ctx, ctx.config.microsoftTeams ? await loadTeamsConnection(ctx) : null),

  startAuthorization: (ctx, who, personal) => startTeamsAuthorization(ctx, who, personal),

  async completeAuthorization(ctx, who, query) {
    const outcome = await completeTeamsAuthorization(ctx, who, query);
    if (outcome.result !== 'connected' || !outcome.connection) return { result: outcome.result, audit: null };
    const connection = outcome.connection;
    return {
      result: outcome.result,
      audit: {
        before: outcome.replaced ? { accountEmail: outcome.replaced.accountEmail, status: outcome.replaced.status } : null,
        after: { accountEmail: connection.accountEmail, scopes: connection.scopes, recordings: teamsRecordingsGranted(connection) },
      },
    };
  },

  async disconnect(ctx) {
    const { removed } = await disconnectTeams(ctx);
    return { response: { disconnected: Boolean(removed) }, audit: removed ? { before: { accountEmail: removed.accountEmail, status: removed.status }, after: null } : null };
  },

  completePersonal: (ctx, who, query) => completePersonalTeamsAuthorization(ctx, who, query),
  // Microsoft has no endpoint that revokes one refresh token: deleting it here is all there is.
  forgetPersonal: async () => undefined,
  recordingsAllowed: (account) => teamsRecordingsGranted(account),

  async meetingsOf(reader, eventIds) {
    if (!eventIds.length) return new Set();
    const rows = await reader.select({ eventId: calendarEventTeamsMeetings.eventId }).from(calendarEventTeamsMeetings).where(inArray(calendarEventTeamsMeetings.eventId, [...eventIds]));
    return new Set(rows.map((row) => row.eventId));
  },

  /** Creates the Teams meeting of a live online class; a manual link is never replaced, and asking again changes nothing. */
  async createMeeting(ctx, tx, row, by) {
    const teams = requireTeamsConfig(ctx);
    if (row.status === 'cancelled') throw cancelledConflict();
    if (row.scope !== 'course' || row.sessionMode !== 'live_online') {
      throw new ApiProblem(422, 'TEAMS_SESSION_REQUIRED', 'A Microsoft Teams meeting can only be created for live online teaching sessions.');
    }
    const [existing] = await tx.select().from(calendarEventTeamsMeetings).where(eq(calendarEventTeamsMeetings.eventId, row.id));
    if (existing && row.joinUrl === existing.joinUrl) return null;
    if (row.joinUrl) throw new ApiProblem(409, 'TEAMS_JOIN_LINK_EXISTS', 'This session already has a classroom link. Remove it first to create a Microsoft Teams meeting.');
    if (existing && !existing.cancelledAt) return { joinUrl: existing.joinUrl };
    const account = await accountForNewMeeting(tx, by.userId, 'microsoft_teams');
    const options = await meetingOptions(tx);
    const meeting = await withTeamsToken(ctx, 'creating a meeting', async (token, used) => ({ ...(await createOnlineMeeting(teams, token, details(row), options)), subject: used.accountObjectId }), account);
    const values = { meetingId: meeting.id, joinUrl: meeting.joinUrl, createdByUserId: by.userId, createdAt: by.at, cancelledAt: null, recordingsCheckedAt: null };
    await tx
      .insert(calendarEventTeamsMeetings)
      .values({ eventId: row.id, courseId: row.courseId!, ...values })
      .onConflictDoUpdate({ target: calendarEventTeamsMeetings.eventId, set: values });
    await recordHost(tx, row, 'microsoft_teams', account, meeting.subject);
    await recordAudit(tx, by.request, {
      action: 'microsoft_teams.meeting_created',
      entityType: 'calendar_event',
      entityId: row.id,
      before: null,
      after: { meeting: true, ...(account.kind === 'personal' ? { ownAccount: true } : {}) },
    });
    return { joinUrl: meeting.joinUrl };
  },

  async updateMeeting(ctx, tx, previous, row) {
    if (row.status === 'cancelled') return;
    const same = previous.title === row.title && previous.startsAt.getTime() === row.startsAt.getTime() && previous.endsAt.getTime() === row.endsAt.getTime();
    if (same) return;
    const managed = await manageable(ctx, tx, row);
    if (!managed) return;
    const teams = requireTeamsConfig(ctx);
    await withTeamsToken(ctx, 'updating a meeting', (token) => tolerateGone(ctx, row.id, () => updateOnlineMeeting(teams, token, managed.meeting.meetingId, details(row))), managed.host);
  },

  async cancelMeeting(ctx, tx, row) {
    const managed = await manageable(ctx, tx, row);
    if (!managed) return;
    const teams = requireTeamsConfig(ctx);
    await withTeamsToken(ctx, 'cancelling a meeting', (token) => deleteOnlineMeeting(teams, token, managed.meeting.meetingId), managed.host);
    await tx.update(calendarEventTeamsMeetings).set({ cancelledAt: ctx.now() }).where(eq(calendarEventTeamsMeetings.eventId, row.id));
  },

  // Teams recordings are listed only for staff (the spec's "when staff open the class"); students see what was imported.
  importRecordingsOnVisit: (ctx, events, viewer) => (viewer.staff ? importTeamsOnVisit(ctx, events) : Promise.resolve()),

  checkRecordingsNow: (ctx, event) => checkTeamsNow(ctx, event),
};
