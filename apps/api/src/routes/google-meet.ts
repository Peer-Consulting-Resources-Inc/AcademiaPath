/**
 * AP-MEET-02 Administration › Integrations › Google Meet. Only administrators see the connected account, connect one
 * (OAuth 2.0 with PKCE, see integrations/google-meet/connection.ts) or disconnect it; every signed-in person may ask
 * whether meetings can be created (no account details). Without GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and
 * MEET_TOKEN_KEY everything answers "not configured" and Google is never called.
 *
 * The callback is a browser navigation from Google back to the web app (proxied under /api/v1): it always redirects to
 * /admin/integrations?googleMeet=<result>, never shows an error page, and its code and state are redacted from the
 * request log (http/observability.ts). Connecting and disconnecting are audited with the account email, never a token.
 *
 * AP-MEET-03: connecting, the callback and disconnecting go through the live-class provider boundary
 * (integrations/google-meet/provider.ts); the routes, answers and audit records are unchanged.
 *
 * AP-MEET-04: the callback also serves people connecting their own account (the state says so; meeting-accounts.ts), and
 * the availability is the caller's: connected as well while only their own account is.
 *
 * AP-REBUILD-01: administrators choose whether classes record by themselves (audited) and apply it to the classes that
 * have not started (audited).
 */
import type { FastifyPluginAsync } from 'fastify';
import { recordAudit, recordAuditAs } from '../audit.js';
import { isAdministrator } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import { findActiveSession } from '../auth/sessions.js';
import { isWellFormedSessionToken } from '../auth/tokens.js';
import { clientAddress } from '../http/client-address.js';
import { canAutoRecord, loadConnection, redirectUris, requireMeetConfig, statusOf } from '../integrations/google-meet/connection.js';
import { googleMeetProvider } from '../integrations/google-meet/provider.js';
import { isPersonalState } from '../integrations/live-class/accounts.js';
import { applyMeetOptions, meetOptions, saveMeetOptions, type MeetOptions } from '../integrations/google-meet/options.js';
import { meetAvailabilitySchema, meetConnectSchema, meetDisconnectSchema, meetIntegrationSchema, meetOptionsSchema } from './google-meet-schemas.js';
import { applyInputSchema, applyReportSchema } from './live-class-schemas.js';
import { finishPersonalConnection, meetingAvailability } from './meeting-accounts.js';

/** The audit records' entity: the one Google Meet integration (a fixed id; the connection row itself has id 1). */
const ENTITY_ID = '00000000-0000-4000-8000-00000000ae01';
const RESULT_PAGE = '/admin/integrations';

export const googleMeetRoutes: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const admin = { preValidation: [app.requireAuth, app.requireAdministrator] };
  const adminWrite = { preValidation: [app.requireAuth, app.requireAdministrator, app.requireCsrf] };

  app.get('/integrations/google-meet', { ...admin, schema: { response: { 200: meetIntegrationSchema } } }, async () => {
    const row = await loadConnection(app);
    const status = statusOf(app, row);
    const shown = status === 'connected' || status === 'reconnect_needed';
    return {
      status,
      accountEmail: shown ? row!.accountEmail : null,
      connectedAt: shown ? row!.connectedAt.toISOString() : null,
      autoRecording: shown && canAutoRecord(row),
      recordAutomatically: (await meetOptions(db)).recordAutomatically,
      accessType: config.googleMeet?.accessType ?? null,
      redirectUris: redirectUris(app),
    };
  });

  app.get('/integrations/google-meet/availability', { preValidation: [app.requireAuth], schema: { response: { 200: meetAvailabilitySchema } } }, async (request) => ({
    status: await meetingAvailability(app, getAuth(request).user.id, 'google_meet'),
  }));

  app.post('/integrations/google-meet/connect', { ...adminWrite, schema: { response: { 200: meetConnectSchema } } }, async (request) => {
    requireMeetConfig(app);
    const auth = getAuth(request);
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
    return { authorizationUrl: await googleMeetProvider.startAuthorization(app, { userId: auth.user.id, sessionId: auth.sessionId, origin }) };
  });

  // No query schema: whatever Google (or anyone) sends, the answer is a redirect; completeAuthorization checks the values.
  app.get<{ Querystring: Record<string, unknown> }>(
    '/integrations/google-meet/callback',
    async (request, reply) => {
      // The sign-in session from the cookie (not requireAuth: this is a page navigation, it must always redirect).
      const token = request.cookies[config.session.cookieName];
      const session = token && isWellFormedSessionToken(token) ? await findActiveSession(db, token) : null;
      if (isPersonalState(request.query.state)) return finishPersonalConnection(app, request, reply, 'google_meet', session);
      const who = session ? { userId: session.user.id, sessionId: session.sessionId, isAdministrator: isAdministrator(session.user) } : null;
      const outcome = await googleMeetProvider.completeAuthorization(app, who, request.query);
      if (outcome.result === 'connected' && outcome.audit && who) {
        await recordAuditAs(db, { userId: who.userId, ip: clientAddress(request) }, {
          action: 'google_meet.connected',
          entityType: 'integration',
          entityId: ENTITY_ID,
          before: outcome.audit.before,
          after: outcome.audit.after,
        });
      }
      reply.header('cache-control', 'no-store');
      reply.header('referrer-policy', 'no-referrer');
      return reply.redirect(`${RESULT_PAGE}?googleMeet=${outcome.result}`, 302);
    },
  );

  // ---- AP-REBUILD-01: whether classes record by themselves ----

  app.put<{ Body: MeetOptions }>(
    '/integrations/google-meet/meeting-options',
    { ...adminWrite, schema: { body: meetOptionsSchema, response: { 200: meetOptionsSchema } } },
    async (request) => {
      requireMeetConfig(app);
      const { recordAutomatically } = request.body;
      return db.transaction(async (tx) => {
        const before = await meetOptions(tx);
        if (before.recordAutomatically === recordAutomatically) return before;
        await saveMeetOptions(tx, { recordAutomatically }, getAuth(request).user.id, app.now());
        await recordAudit(tx, request, { action: 'google_meet.meeting_options_changed', entityType: 'integration', entityId: ENTITY_ID, before, after: { recordAutomatically } });
        return { recordAutomatically };
      });
    },
  );

  app.post<{ Body: { after?: string | null } }>(
    '/integrations/google-meet/meeting-options/apply',
    { ...adminWrite, schema: { body: applyInputSchema, response: { 200: applyReportSchema } } },
    async (request) => {
      const options = await meetOptions(db);
      const { updated, failed, next } = await applyMeetOptions(app, options, request.body.after ?? null);
      await recordAudit(db, request, { action: 'google_meet.meeting_options_applied', entityType: 'integration', entityId: ENTITY_ID, before: null, after: { ...options, updated, failed: failed.length } });
      return { updated, failed: failed.map((item) => ({ ...item, startsAt: item.startsAt.toISOString() })), next };
    },
  );

  app.delete('/integrations/google-meet', { ...adminWrite, schema: { response: { 200: meetDisconnectSchema } } }, async (request) => {
    const { response, audit } = await googleMeetProvider.disconnect(app);
    if (audit) await recordAudit(db, request, { action: 'google_meet.disconnected', entityType: 'integration', entityId: ENTITY_ID, before: audit.before, after: audit.after });
    return response;
  });
};
