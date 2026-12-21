/**
 * AP-MAIL-01 Administration › Integrations › Email notifications. Administrators only: the status (not granted, off,
 * on), the switch (off by default), a test email to themselves and "Send waiting emails". Emails are sent from the
 * Google account connected for Google Meet, which must have granted the optional gmail.send permission. Switching and
 * test emails are audited without addresses or content.
 */
import type { FastifyPluginAsync } from 'fastify';
import { recordAudit } from '../audit.js';
import { getAuth } from '../auth/hooks.js';
import { ApiProblem } from '../http/errors.js';
import { loadConnection } from '../integrations/google-meet/connection.js';
import { renderTestEmail } from '../messaging/email/content.js';
import { buildMime, toRaw } from '../messaging/email/mime.js';
import { emailStatus, isDeliverable, outboxCounts, startEmail, stopEmail } from '../messaging/email/outbox.js';
import { ADMIN_BUDGET_MS, SENDER_NAME, SETTINGS_PATH, sendOne, sendQueuedEmails, webBase } from '../messaging/email/send.js';
import { emailIntegrationSchema, emailSendResultSchema, emailSwitchSchema, emailTestResultSchema } from './email-schemas.js';

/** The audit records' entity: the one email integration (a fixed id). */
const ENTITY_ID = '00000000-0000-4000-8000-00000000ae02';
const notGranted = () =>
  new ApiProblem(409, 'EMAIL_NOT_GRANTED', 'Email needs the Google account connected under Integrations, with permission to send email. Connect it again and allow sending email.');

export const emailRoutes: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const admin = { preValidation: [app.requireAuth, app.requireAdministrator] };
  const adminWrite = { preValidation: [app.requireAuth, app.requireAdministrator, app.requireCsrf] };
  const configured = () => Boolean(config.googleMeet);

  const describe = async () => {
    const status = await emailStatus(db, configured());
    const connection = status === 'not_granted' ? null : await loadConnection(app);
    return { status, senderEmail: connection?.accountEmail ?? null, ...(await outboxCounts(db, app.now())) };
  };

  app.get('/integrations/email', { ...admin, schema: { response: { 200: emailIntegrationSchema } } }, async () => describe());

  app.put<{ Body: { enabled: boolean } }>('/integrations/email', { ...adminWrite, schema: { body: emailSwitchSchema, response: { 200: emailIntegrationSchema } } }, async (request) => {
    const { user } = getAuth(request);
    const before = await emailStatus(db, configured());
    if (request.body.enabled) {
      if (before === 'not_granted') throw notGranted();
      if (before === 'off') await startEmail(db, app.now(), user.id);
    } else {
      // Off: emails still waiting are dropped.
      await stopEmail(db, app.now(), user.id);
    }
    const after = await describe();
    if (before !== after.status && (before === 'on' || after.status === 'on')) {
      await recordAudit(db, request, {
        action: after.status === 'on' ? 'email.enabled' : 'email.disabled',
        entityType: 'integration',
        entityId: ENTITY_ID,
        before: { status: before },
        after: { status: after.status },
      });
    }
    return after;
  });

  app.post('/integrations/email/test', { ...adminWrite, schema: { response: { 200: emailTestResultSchema } } }, async (request) => {
    const { user } = getAuth(request);
    if ((await emailStatus(db, configured())) === 'not_granted') throw notGranted();
    if (!isDeliverable(user.email)) {
      throw new ApiProblem(409, 'EMAIL_ADDRESS_RESERVED', 'Your account address is in a reserved test domain, so no email is sent to it.');
    }
    const locale = user.preferredLocale === 'en' ? 'en' : 'es';
    const base = webBase(app);
    const content = renderTestEmail(locale, `${base}/admin/integrations`, `${base}${SETTINGS_PATH}`);
    const outcome = await sendOne(
      app,
      (connection) =>
        toRaw(buildMime({ fromName: SENDER_NAME, from: connection.accountEmail, to: [user.email], bcc: [], subject: content.subject, text: content.text, html: content.html, language: locale })),
      ADMIN_BUDGET_MS,
    );
    if (!outcome.ok) {
      if (outcome.error instanceof ApiProblem) throw outcome.error;
      throw new ApiProblem(502, 'EMAIL_SEND_FAILED', 'Google did not accept the test email. Nothing was sent; try again in a moment.');
    }
    await recordAudit(db, request, { action: 'email.test_sent', entityType: 'integration', entityId: ENTITY_ID, before: null, after: { sent: true } });
    return { sentTo: user.email };
  });

  app.post('/integrations/email/send-waiting', { ...adminWrite, schema: { response: { 200: emailSendResultSchema } } }, async () => {
    const status = await emailStatus(db, configured());
    if (status === 'not_granted') throw notGranted();
    if (status === 'off') throw new ApiProblem(409, 'EMAIL_OFF', 'Email notifications are off. Turn them on first.');
    return sendQueuedEmails(app, ADMIN_BUDGET_MS);
  });
};
