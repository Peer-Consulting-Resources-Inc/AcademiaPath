/**
 * AP-MEET-02 Administration › Integrations › Google Meet. Only administrators see the connected account, connect one
 * (OAuth 2.0 with PKCE, see integrations/google-meet/connection.ts) or disconnect it; every signed-in person may ask
 * whether meetings can be created (no account details). Without GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and
 * MEET_TOKEN_KEY everything answers "not configured" and Google is never called.
 *
 * The callback is a browser navigation from Google back to the web app (proxied under /api/v1): it always redirects to
 * /admin/integrations?googleMeet=<result>, never shows an error page, and its code and state are redacted from the
 * request log (http/observability.ts). Connecting and disconnecting are audited with the account email, never a token.
 */
import type { FastifyPluginAsync } from 'fastify';
import { recordAudit, recordAuditAs } from '../audit.js';
import { isAdministrator } from '../auth/authorization.js';
import { getAuth } from '../auth/hooks.js';
import { findActiveSession } from '../auth/sessions.js';
import { isWellFormedSessionToken } from '../auth/tokens.js';
import { clientAddress } from '../http/client-address.js';
import { canAutoRecord, completeAuthorization, disconnect, loadConnection, redirectUris, requireMeetConfig, startAuthorization, statusOf } from '../integrations/google-meet/connection.js';
import { meetAvailabilitySchema, meetConnectSchema, meetDisconnectSchema, meetIntegrationSchema } from './google-meet-schemas.js';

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
      accessType: config.googleMeet?.accessType ?? null,
      redirectUris: redirectUris(app),
    };
  });

  app.get('/integrations/google-meet/availability', { preValidation: [app.requireAuth], schema: { response: { 200: meetAvailabilitySchema } } }, async () => ({
    status: statusOf(app, config.googleMeet ? await loadConnection(app) : null),
  }));

  app.post('/integrations/google-meet/connect', { ...adminWrite, schema: { response: { 200: meetConnectSchema } } }, async (request) => {
    requireMeetConfig(app);
    const auth = getAuth(request);
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
    return { authorizationUrl: await startAuthorization(app, { userId: auth.user.id, sessionId: auth.sessionId, origin }) };
  });

  // No query schema: whatever Google (or anyone) sends, the answer is a redirect; completeAuthorization checks the values.
  app.get<{ Querystring: Record<string, unknown> }>(
    '/integrations/google-meet/callback',
    async (request, reply) => {
      // The sign-in session from the cookie (not requireAuth: this is a page navigation, it must always redirect).
      const token = request.cookies[config.session.cookieName];
      const session = token && isWellFormedSessionToken(token) ? await findActiveSession(db, token) : null;
      const who = session ? { userId: session.user.id, sessionId: session.sessionId, isAdministrator: isAdministrator(session.user) } : null;
      const outcome = await completeAuthorization(app, who, request.query);
      if (outcome.result === 'connected' && outcome.connection && who) {
        const connection = outcome.connection;
        await recordAuditAs(db, { userId: who.userId, ip: clientAddress(request) }, {
          action: 'google_meet.connected',
          entityType: 'integration',
          entityId: ENTITY_ID,
          before: outcome.replaced ? { accountEmail: outcome.replaced.accountEmail, status: outcome.replaced.status } : null,
          after: { accountEmail: connection.accountEmail, scopes: connection.scopes, autoRecording: canAutoRecord(connection) },
        });
      }
      reply.header('cache-control', 'no-store');
      reply.header('referrer-policy', 'no-referrer');
      return reply.redirect(`${RESULT_PAGE}?googleMeet=${outcome.result}`, 302);
    },
  );

  app.delete('/integrations/google-meet', { ...adminWrite, schema: { response: { 200: meetDisconnectSchema } } }, async (request) => {
    const { removed, revokedAtGoogle } = await disconnect(app);
    if (removed) {
      await recordAudit(db, request, {
        action: 'google_meet.disconnected',
        entityType: 'integration',
        entityId: ENTITY_ID,
        before: { accountEmail: removed.accountEmail, status: removed.status },
        after: { revokedAtGoogle },
      });
    }
    return { revokedAtGoogle };
  });
};
