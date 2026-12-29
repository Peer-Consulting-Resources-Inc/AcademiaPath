/**
 * AP-MEET-03 Administration › Integrations › Microsoft Teams and the live-class platform setting.
 *
 * Teams (as Google Meet, AP-MEET-02): only administrators see the connected account, connect one (OAuth 2.0 with PKCE on
 * the Microsoft identity platform of the configured tenant, integrations/microsoft-teams/connection.ts) or disconnect
 * it; every signed-in person may ask whether Teams meetings can be created (no account details). Without
 * MICROSOFT_OAUTH_CLIENT_ID, MICROSOFT_OAUTH_CLIENT_SECRET, MICROSOFT_TENANT_ID and MEET_TOKEN_KEY everything answers
 * "not configured" and Microsoft is never called. The callback always redirects to
 * /admin/integrations?microsoftTeams=<result>; its code and state are redacted from the request log.
 *
 * The platform: every signed-in person reads it (the class form follows it); administrators choose it (audited). A
 * platform that needs a connection can only be chosen while it is connected.
 *
 * AP-MEET-04: the callback also serves people connecting their own account (the state says so; meeting-accounts.ts), and
 * the availability is the caller's: connected as well while only their own account is.
 *
 * AP-MEET-06: administrators choose who skips the lobby and who can present in new Teams meetings (audited), apply that to
 * the classes that have not started (audited), and check that the connection still works. AP-REBUILD-01: also whether the
 * meetings record by themselves, and how recordings found at Google or Microsoft reach students.
 */
import type { FastifyPluginAsync } from 'fastify';
import { recordAudit, recordAuditAs } from '../audit.js';
import { isAdministrator } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import { findActiveSession } from '../auth/sessions.js';
import { isWellFormedSessionToken } from '../auth/tokens.js';
import { clientAddress } from '../http/client-address.js';
import { ApiProblem } from '../http/errors.js';
import { isPersonalState } from '../integrations/live-class/accounts.js';
import {
  currentPlatform,
  LIVE_PLATFORMS,
  recordingsVisibility,
  savePlatform,
  saveRecordingsVisibility,
  type LivePlatform,
  type RecordingsVisibility,
} from '../integrations/live-class/provider.js';
import { PROVIDERS } from '../integrations/live-class/registry.js';
import { checkTeamsConnection, loadTeamsConnection, requireTeamsConfig, teamsFilesGranted, teamsRecordingsGranted, teamsRedirectUris, teamsStatusOf } from '../integrations/microsoft-teams/connection.js';
import type { MeetingOptions } from '../integrations/microsoft-teams/graph.js';
import { applyMeetingOptions, meetingOptions, saveMeetingOptions } from '../integrations/microsoft-teams/options.js';
import { microsoftTeamsProvider } from '../integrations/microsoft-teams/provider.js';
import { finishPersonalConnection, meetingAvailability } from './meeting-accounts.js';
import { applyInputSchema, applyReportSchema } from './live-class-schemas.js';
import {
  livePlatformInputSchema,
  livePlatformSchema,
  recordingsVisibilitySchema,
  teamsAvailabilitySchema,
  teamsCheckSchema,
  teamsConnectSchema,
  teamsDisconnectSchema,
  teamsIntegrationSchema,
  teamsMeetingOptionsSchema,
} from './microsoft-teams-schemas.js';

/** The audit records' entities: the Teams integration and the platform setting (fixed ids). */
const TEAMS_ENTITY_ID = '00000000-0000-4000-8000-00000000ae03';
const PLATFORM_ENTITY_ID = '00000000-0000-4000-8000-00000000ae04';
const RESULT_PAGE = '/admin/integrations';

export const microsoftTeamsRoutes: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const admin = { preValidation: [app.requireAuth, app.requireAdministrator] };
  const adminWrite = { preValidation: [app.requireAuth, app.requireAdministrator, app.requireCsrf] };

  app.get('/integrations/microsoft-teams', { ...admin, schema: { response: { 200: teamsIntegrationSchema } } }, async () => {
    const row = await loadTeamsConnection(app);
    const status = teamsStatusOf(app, row);
    const shown = status === 'connected' || status === 'reconnect_needed';
    return {
      status,
      accountEmail: shown ? row!.accountEmail : null,
      connectedAt: shown ? row!.connectedAt.toISOString() : null,
      recordings: shown && teamsRecordingsGranted(row),
      recordingFiles: shown && teamsFilesGranted(row),
      tenantId: config.microsoftTeams?.tenantId ?? null,
      redirectUris: teamsRedirectUris(app),
      meetingOptions: await meetingOptions(db),
    };
  });

  app.get('/integrations/microsoft-teams/availability', { preValidation: [app.requireAuth], schema: { response: { 200: teamsAvailabilitySchema } } }, async (request) => ({
    status: await meetingAvailability(app, getAuth(request).user.id, 'microsoft_teams'),
  }));

  app.post('/integrations/microsoft-teams/connect', { ...adminWrite, schema: { response: { 200: teamsConnectSchema } } }, async (request) => {
    requireTeamsConfig(app);
    const auth = getAuth(request);
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
    return { authorizationUrl: await microsoftTeamsProvider.startAuthorization(app, { userId: auth.user.id, sessionId: auth.sessionId, origin }) };
  });

  // No query schema: whatever Microsoft (or anyone) sends, the answer is a redirect; the provider checks the values.
  app.get<{ Querystring: Record<string, unknown> }>('/integrations/microsoft-teams/callback', async (request, reply) => {
    const token = request.cookies[config.session.cookieName];
    const session = token && isWellFormedSessionToken(token) ? await findActiveSession(db, token) : null;
    if (isPersonalState(request.query.state)) return finishPersonalConnection(app, request, reply, 'microsoft_teams', session);
    const who = session ? { userId: session.user.id, sessionId: session.sessionId, isAdministrator: isAdministrator(session.user) } : null;
    const outcome = await microsoftTeamsProvider.completeAuthorization(app, who, request.query);
    if (outcome.result === 'connected' && outcome.audit && who) {
      await recordAuditAs(db, { userId: who.userId, ip: clientAddress(request) }, {
        action: 'microsoft_teams.connected',
        entityType: 'integration',
        entityId: TEAMS_ENTITY_ID,
        before: outcome.audit.before,
        after: outcome.audit.after,
      });
    }
    reply.header('cache-control', 'no-store');
    reply.header('referrer-policy', 'no-referrer');
    return reply.redirect(`${RESULT_PAGE}?microsoftTeams=${outcome.result}`, 302);
  });

  app.delete('/integrations/microsoft-teams', { ...adminWrite, schema: { response: { 200: teamsDisconnectSchema } } }, async (request) => {
    const { response, audit } = await microsoftTeamsProvider.disconnect(app);
    if (audit) await recordAudit(db, request, { action: 'microsoft_teams.disconnected', entityType: 'integration', entityId: TEAMS_ENTITY_ID, before: audit.before, after: audit.after });
    return response;
  });

  // ---- AP-MEET-06: the lobby, the presenters and the connection check ----

  app.put<{ Body: MeetingOptions }>(
    '/integrations/microsoft-teams/meeting-options',
    { ...adminWrite, schema: { body: teamsMeetingOptionsSchema, response: { 200: teamsMeetingOptionsSchema } } },
    async (request) => {
      requireTeamsConfig(app);
      const { lobbyBypass, presenters, recordAutomatically } = request.body;
      return db.transaction(async (tx) => {
        const before = await meetingOptions(tx);
        const after = { lobbyBypass, presenters, recordAutomatically };
        if (before.lobbyBypass === lobbyBypass && before.presenters === presenters && before.recordAutomatically === recordAutomatically) return before;
        await saveMeetingOptions(tx, after, getAuth(request).user.id, app.now());
        await recordAudit(tx, request, { action: 'microsoft_teams.meeting_options_changed', entityType: 'integration', entityId: TEAMS_ENTITY_ID, before, after });
        return after;
      });
    },
  );

  app.post<{ Body: { after?: string | null } }>(
    '/integrations/microsoft-teams/meeting-options/apply',
    { ...adminWrite, schema: { body: applyInputSchema, response: { 200: applyReportSchema } } },
    async (request) => {
      const options = await meetingOptions(db);
      const { updated, failed, next } = await applyMeetingOptions(app, options, request.body.after ?? null);
      await recordAudit(db, request, {
        action: 'microsoft_teams.meeting_options_applied',
        entityType: 'integration',
        entityId: TEAMS_ENTITY_ID,
        before: null,
        after: { ...options, updated, failed: failed.length },
      });
      return { updated, failed: failed.map((item) => ({ ...item, startsAt: item.startsAt.toISOString() })), next };
    },
  );

  app.post('/integrations/microsoft-teams/check', { ...adminWrite, schema: { response: { 200: teamsCheckSchema } } }, async () => ({ result: await checkTeamsConnection(app) }));

  // ---- The live-class platform ----

  /** Which platforms can be chosen now: pasted links always; Meet and Teams while connected. */
  const choices = async () =>
    Promise.all(
      LIVE_PLATFORMS.map(async (platform) => ({
        platform,
        available: platform === 'zoom' || platform === 'other' ? true : (await PROVIDERS[platform].status(app)) === 'connected',
      })),
    );

  app.get('/integrations/live-class-platform', { preValidation: [app.requireAuth], schema: { response: { 200: livePlatformSchema } } }, async () => ({
    platform: await currentPlatform(db),
    choices: await choices(),
  }));

  app.put<{ Body: { platform: LivePlatform } }>(
    '/integrations/live-class-platform',
    { ...adminWrite, schema: { body: livePlatformInputSchema, response: { 200: livePlatformSchema } } },
    async (request) => {
      const wanted = request.body.platform;
      const before = await currentPlatform(db);
      if (wanted !== before) {
        const available = (await choices()).find((choice) => choice.platform === wanted)?.available;
        if (!available) {
          throw new ApiProblem(409, 'PLATFORM_NOT_CONNECTED', 'Connect this platform under Administration › Integrations before choosing it for live classes.');
        }
        await db.transaction(async (tx) => {
          await savePlatform(tx, wanted, getAuth(request).user.id, app.now());
          await recordAudit(tx, request, { action: 'live_class.platform_changed', entityType: 'integration', entityId: PLATFORM_ENTITY_ID, before: { platform: before }, after: { platform: wanted } });
        });
      }
      return { platform: await currentPlatform(db), choices: await choices() };
    },
  );

  // ---- AP-REBUILD-01: how imported recordings reach students ----

  app.get('/integrations/live-class-recordings', { preValidation: [app.requireAuth, app.requireAdministrator], schema: { response: { 200: recordingsVisibilitySchema } } }, async () => ({
    visibility: await recordingsVisibility(db),
  }));

  /** Applies to recordings found from now on: those already here keep the visibility they have. */
  app.put<{ Body: { visibility: RecordingsVisibility } }>(
    '/integrations/live-class-recordings',
    { ...adminWrite, schema: { body: recordingsVisibilitySchema, response: { 200: recordingsVisibilitySchema } } },
    async (request) => {
      const { visibility } = request.body;
      return db.transaction(async (tx) => {
        const before = await recordingsVisibility(tx);
        if (before !== visibility) {
          await saveRecordingsVisibility(tx, visibility, getAuth(request).user.id, app.now());
          await recordAudit(tx, request, { action: 'live_class.recordings_visibility_changed', entityType: 'integration', entityId: PLATFORM_ENTITY_ID, before: { visibility: before }, after: { visibility } });
        }
        return { visibility };
      });
    },
  );
};
