/**
 * AP-MEET-04: people who schedule classes host them on their own Google or Microsoft account.
 *
 * My meeting account: whoever can schedule classes connects one for the platform administrators chose (Google Meet or
 * Microsoft Teams), sees it and disconnects it: always and only their own (no route takes a person). Someone who can no
 * longer schedule classes still sees and disconnects what they connected. The answer lists the upcoming classes an
 * account hosts, which become link-only when it is disconnected (live-class/accounts.ts).
 *
 * The provider sends the browser back to the same callback as the institution connection (routes/google-meet.ts and
 * routes/microsoft-teams.ts); the state says it is personal, and `finishPersonalConnection` takes it from there, back to
 * /meeting-account?<googleMeet|microsoftTeams>=<result>.
 *
 * Administration › Integrations lists every personal account and can revoke one, which works like its owner's
 * disconnect. Connecting, disconnecting and revoking are audited with the account email, never a token.
 */
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { recordAudit, recordAuditAs } from '../audit.js';
import { canInCourse, getCourseAccess } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import type { SafeUser } from '../auth/types.js';
import { calendarEvents, personalMeetingAccounts, users } from '../db/schema/index.js';
import { clientAddress } from '../http/client-address.js';
import { ApiProblem } from '../http/errors.js';
import { canScheduleClasses, hostingAccount, overlapsOnAccount, personalAccountById, personalAccountOf, upcomingClassesOf, type PersonalAccount } from '../integrations/live-class/accounts.js';
import { currentPlatform, platformOfClass, type ConnectedPlatform, type LivePlatform, type ProviderStatus } from '../integrations/live-class/provider.js';
import { PROVIDERS, providerOfEvent } from '../integrations/live-class/registry.js';
import {
  accountParamsSchema,
  meetingAccountConnectSchema,
  meetingAccountListSchema,
  meetingAccountRemovedSchema,
  myMeetingAccountSchema,
  overlapQuerySchema,
  overlapSchema,
  platformParamsSchema,
} from './meeting-accounts-schemas.js';

const RESULT_PAGE = '/meeting-account';
const RESULT_PARAM: Record<ConnectedPlatform, string> = { google_meet: 'googleMeet', microsoft_teams: 'microsoftTeams' };
const connects = (platform: LivePlatform): platform is ConnectedPlatform => platform === 'google_meet' || platform === 'microsoft_teams';
const notFound = () => new ApiProblem(404, 'NOT_FOUND', 'Meeting account not found.');
const forbidden = () => new ApiProblem(403, 'FORBIDDEN', 'Only people who can schedule classes can use a meeting account of their own.');

/** The personal half of a provider's callback: stores the account, audits it and returns to "My meeting account". */
export async function finishPersonalConnection(
  app: FastifyInstance,
  request: FastifyRequest<{ Querystring: Record<string, unknown> }>,
  reply: FastifyReply,
  platform: ConnectedPlatform,
  session: { user: SafeUser; sessionId: string } | null,
) {
  const who = session ? { userId: session.user.id, sessionId: session.sessionId, canSchedule: await canScheduleClasses(app.db, session.user) } : null;
  const { result, account } = await PROVIDERS[platform].completePersonal(app, who, request.query);
  if (account && who) {
    await recordAuditAs(app.db, { userId: who.userId, ip: clientAddress(request) }, {
      action: 'meeting_account.connected',
      entityType: 'meeting_account',
      entityId: account.id,
      before: null,
      after: { platform, accountEmail: account.accountEmail, scopes: account.scopes },
    });
  }
  reply.header('cache-control', 'no-store');
  reply.header('referrer-policy', 'no-referrer');
  return reply.redirect(`${RESULT_PAGE}?${RESULT_PARAM[platform]}=${result}`, 302);
}

/** Whether this person can create meetings on a platform: on the institution account or their own (no account details). */
export async function meetingAvailability(app: FastifyInstance, userId: string, platform: ConnectedPlatform): Promise<ProviderStatus> {
  const status = await PROVIDERS[platform].status(app);
  if (status === 'not_configured' || status === 'connected') return status;
  return (await personalAccountOf(app.db, userId, platform))?.status === 'connected' ? 'connected' : status;
}

export const meetingAccountRoutes: FastifyPluginAsync = async (app) => {
  const { db } = app;
  const authenticated = { preValidation: [app.requireAuth] };
  const authenticatedWrite = { preValidation: [app.requireAuth, app.requireCsrf] };
  const admin = { preValidation: [app.requireAuth, app.requireAdministrator] };
  const adminWrite = { preValidation: [app.requireAuth, app.requireAdministrator, app.requireCsrf] };

  const view = async (account: PersonalAccount) => ({
    platform: account.platform,
    status: account.status,
    accountEmail: account.accountEmail,
    connectedAt: account.connectedAt,
    recordings: PROVIDERS[account.platform as ConnectedPlatform].recordingsAllowed(account),
    ...(await upcomingClassesOf(db, account.id, app.now())),
  });

  /** Deletes an account here (its classes become link-only), audits it, then gives its grant back to the provider. */
  async function remove(request: FastifyRequest, account: PersonalAccount, action: 'meeting_account.disconnected' | 'meeting_account.revoked') {
    const { removed, upcomingCount } = await db.transaction(async (tx) => {
      // Waits for a class being created on this account right now, so it is counted and becomes link-only as well.
      const [row] = await tx.select().from(personalMeetingAccounts).where(eq(personalMeetingAccounts.id, account.id)).for('update');
      if (!row) throw notFound();
      const { upcomingCount } = await upcomingClassesOf(tx, row.id, app.now());
      await tx.delete(personalMeetingAccounts).where(eq(personalMeetingAccounts.id, row.id));
      await recordAudit(tx, request, {
        action,
        entityType: 'meeting_account',
        entityId: row.id,
        before: { platform: row.platform, accountEmail: row.accountEmail, status: row.status, ownerUserId: row.userId },
        after: { linkOnlyClasses: upcomingCount },
      });
      return { removed: row, upcomingCount };
    });
    await PROVIDERS[removed.platform as ConnectedPlatform].forgetPersonal(app, removed);
    return { linkOnlyClasses: upcomingCount };
  }

  // ---- My meeting account ----

  app.get('/me/meeting-account', { ...authenticated, schema: { response: { 200: myMeetingAccountSchema } } }, async (request) => {
    const { user } = getAuth(request);
    const canSchedule = await canScheduleClasses(db, user);
    const accounts = await db.select().from(personalMeetingAccounts).where(eq(personalMeetingAccounts.userId, user.id)).orderBy(asc(personalMeetingAccounts.platform));
    if (!canSchedule && !accounts.length) throw forbidden();
    const platform = await currentPlatform(db);
    return {
      platform,
      canConnect: canSchedule && connects(platform) && (await PROVIDERS[platform].status(app)) !== 'not_configured',
      accounts: await Promise.all(accounts.map(view)),
    };
  });

  app.post('/me/meeting-account/connect', { ...authenticatedWrite, schema: { response: { 200: meetingAccountConnectSchema } } }, async (request) => {
    const auth = getAuth(request);
    if (!(await canScheduleClasses(db, auth.user))) throw forbidden();
    const platform = await currentPlatform(db);
    if (!connects(platform)) throw new ApiProblem(409, 'MEETING_ACCOUNT_NOT_USED', 'The current live-class platform uses a pasted link, so there is no account to connect.');
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
    return { authorizationUrl: await PROVIDERS[platform].startAuthorization(app, { userId: auth.user.id, sessionId: auth.sessionId, origin }, true) };
  });

  app.delete<{ Params: { platform: ConnectedPlatform } }>(
    '/me/meeting-account/:platform',
    { ...authenticatedWrite, schema: { params: platformParamsSchema, response: { 200: meetingAccountRemovedSchema } } },
    async (request) => {
      const account = await personalAccountOf(db, getAuth(request).user.id, request.params.platform);
      if (!account) throw notFound();
      return remove(request, account, 'meeting_account.disconnected');
    },
  );

  /**
   * For the class form: whose account hosts a class at this time and whether that account already hosts another one then
   * (nothing about the other class). With `eventId`, a class the person manages: the account that hosts it, itself left out.
   */
  app.get<{ Querystring: { startsAt: string; endsAt: string; eventId?: string } }>(
    '/me/meeting-account/overlap',
    { ...authenticated, schema: { querystring: overlapQuerySchema, response: { 200: overlapSchema } } },
    async (request) => {
      const { user } = getAuth(request);
      const startsAt = new Date(request.query.startsAt);
      const endsAt = new Date(request.query.endsAt);
      const eventId = request.query.eventId ?? null;
      if (!(endsAt.getTime() > startsAt.getTime())) throw new ApiProblem(422, 'EVENT_TIME_INVALID', 'The end must be after the start.');
      let platform: LivePlatform | null = null;
      let hosted = false;
      if (eventId) {
        const [event] = await db.select({ courseId: calendarEvents.courseId }).from(calendarEvents).where(eq(calendarEvents.id, eventId));
        const access = event?.courseId ? await getCourseAccess(db, user, event.courseId) : null;
        if (!access || !canInCourse(access, 'calendar.manage')) throw new ApiProblem(404, 'NOT_FOUND', 'Event not found.');
        const provider = await providerOfEvent(db, eventId);
        hosted = Boolean(provider);
        platform = provider?.platform ?? (await platformOfClass(db, eventId));
      } else if (!(await canScheduleClasses(db, user))) throw forbidden();
      platform ??= await currentPlatform(db);
      const account = connects(platform) ? await hostingAccount(db, user.id, { platform, eventId: hosted ? eventId : null }) : null;
      if (!account || !connects(platform)) return { hostedOn: null, overlaps: false };
      return { hostedOn: account.hostedOn, overlaps: await overlapsOnAccount(db, { platform, subject: account.subject }, { startsAt, endsAt }, eventId) };
    },
  );

  // ---- Administration › Integrations ----

  app.get('/integrations/meeting-accounts', { ...admin, schema: { response: { 200: meetingAccountListSchema } } }, async () => {
    const rows = await db
      .select({ account: personalMeetingAccounts, person: { id: users.id, givenName: users.givenName, familyName: users.familyName, email: users.email } })
      .from(personalMeetingAccounts)
      .innerJoin(users, eq(users.id, personalMeetingAccounts.userId))
      .orderBy(asc(users.familyName), asc(users.givenName), asc(users.id), asc(personalMeetingAccounts.platform));
    const items = [];
    for (const { account, person } of rows) items.push({ id: account.id, person: { id: person.id, name: `${person.givenName} ${person.familyName}`, email: person.email }, ...(await view(account)) });
    return { items };
  });

  app.delete<{ Params: { accountId: string } }>(
    '/integrations/meeting-accounts/:accountId',
    { ...adminWrite, schema: { params: accountParamsSchema, response: { 200: meetingAccountRemovedSchema } } },
    async (request) => {
      const account = await personalAccountById(db, request.params.accountId);
      if (!account) throw notFound();
      return remove(request, account, 'meeting_account.revoked');
    },
  );
};
