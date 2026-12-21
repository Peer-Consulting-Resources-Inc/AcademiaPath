/**
 * AP-MAIL-01 Administration › Integrations › Email notifications. Administrators only: the status (not granted, off,
 * on), the switch (off by default), a test email to themselves and "Send waiting emails". Emails are sent from a
 * connected account that granted its optional send permission (AP-MAIL-02): the Google account connected for Google
 * Meet (gmail.send) or the Microsoft 365 account connected for Teams (Mail.Send); with both, an administrator chooses
 * ("Send from", Google until then). Switching, the choice and test emails are audited without addresses or content.
 */
import type { FastifyPluginAsync } from 'fastify';
import { recordAudit } from '../audit.js';
import { getAuth } from '../auth/hooks.js';
import { ApiProblem } from '../http/errors.js';
import { loadConnection } from '../integrations/google-meet/connection.js';
import { loadTeamsConnection } from '../integrations/microsoft-teams/connection.js';
import { renderTestEmail } from '../messaging/email/content.js';
import {
  chooseSender,
  EMAIL_SENDERS,
  type EmailSender,
  effectiveSender,
  emailStatus,
  isDeliverable,
  outboxCounts,
  sendersAvailable,
  sendersConfigured,
  startEmail,
  stopEmail,
} from '../messaging/email/outbox.js';
import { ADMIN_BUDGET_MS, SETTINGS_PATH, sendOne, sendQueuedEmails, webBase } from '../messaging/email/send.js';
import { emailIntegrationSchema, emailSendResultSchema, emailSenderChoiceSchema, emailSenderSchema, emailSwitchSchema, emailTestResultSchema } from './email-schemas.js';

/** The audit records' entity: the one email integration (a fixed id). */
const ENTITY_ID = '00000000-0000-4000-8000-00000000ae02';
const notGranted = () =>
  new ApiProblem(
    409,
    'EMAIL_NOT_GRANTED',
    'Email needs a Google or Microsoft account connected under Integrations, with permission to send email. Connect it again and allow sending email.',
  );
const senderNotGranted = () =>
  new ApiProblem(409, 'EMAIL_SENDER_NOT_GRANTED', 'That account is not connected with permission to send email. Connect it again and allow sending email.');

export const emailRoutes: FastifyPluginAsync = async (app) => {
  const { db, config } = app;
  const admin = { preValidation: [app.requireAuth, app.requireAdministrator] };
  const adminWrite = { preValidation: [app.requireAuth, app.requireAdministrator, app.requireCsrf] };
  const configured = () => sendersConfigured(config);
  const accountEmail = async (sender: EmailSender) => (sender === 'google' ? await loadConnection(app) : await loadTeamsConnection(app))?.accountEmail ?? null;

  const describe = async () => {
    const status = await emailStatus(db, configured());
    const sender = status === 'not_granted' ? null : await effectiveSender(db, configured());
    return { status, senderEmail: sender ? await accountEmail(sender) : null, ...(await outboxCounts(db, app.now())) };
  };

  const describeSender = async () => {
    const [sender, available] = await Promise.all([effectiveSender(db, configured()), sendersAvailable(db, configured())]);
    const choices = [];
    for (const option of EMAIL_SENDERS) {
      const email = available[option] ? await accountEmail(option) : null;
      if (email) choices.push({ sender: option, accountEmail: email });
    }
    return { sender, choices };
  };

  app.get('/integrations/email', { ...admin, schema: { response: { 200: emailIntegrationSchema } } }, async () => describe());

  app.put<{ Body: { enabled: boolean } }>('/integrations/email', { ...adminWrite, schema: { body: emailSwitchSchema, response: { 200: emailIntegrationSchema } } }, async (request) => {
    const { user } = getAuth(request);
    const before = await emailStatus(db, configured());
    if (request.body.enabled) {
      const sender = await effectiveSender(db, configured());
      if (before === 'not_granted' || !sender) throw notGranted();
      // The account email goes out from is kept from now on (AP-MAIL-02).
      if (before === 'off') await startEmail(db, app.now(), user.id, sender);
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

  // AP-MAIL-02: "Send from": the account email goes out from, among those that can send.
  app.get('/integrations/email/sender', { ...admin, schema: { response: { 200: emailSenderSchema } } }, async () => describeSender());

  app.put<{ Body: { sender: EmailSender } }>(
    '/integrations/email/sender',
    { ...adminWrite, schema: { body: emailSenderChoiceSchema, response: { 200: emailSenderSchema } } },
    async (request) => {
      const { user } = getAuth(request);
      const { sender } = request.body;
      if (!(await sendersAvailable(db, configured()))[sender]) throw senderNotGranted();
      const before = await effectiveSender(db, configured());
      await chooseSender(db, sender, app.now(), user.id);
      if (before !== sender) {
        await recordAudit(db, request, { action: 'email.sender_changed', entityType: 'integration', entityId: ENTITY_ID, before: { sender: before }, after: { sender } });
      }
      return describeSender();
    },
  );

  app.post('/integrations/email/test', { ...adminWrite, schema: { response: { 200: emailTestResultSchema } } }, async (request) => {
    const { user } = getAuth(request);
    const sender = (await emailStatus(db, configured())) === 'not_granted' ? null : await effectiveSender(db, configured());
    if (!sender) throw notGranted();
    if (!isDeliverable(user.email)) {
      throw new ApiProblem(409, 'EMAIL_ADDRESS_RESERVED', 'Your account address is in a reserved test domain, so no email is sent to it.');
    }
    const locale = user.preferredLocale === 'en' ? 'en' : 'es';
    const base = webBase(app);
    const content = renderTestEmail(locale, `${base}/admin/integrations`, `${base}${SETTINGS_PATH}`);
    const outcome = await sendOne(app, sender, { recipients: [user.email], content, locale }, ADMIN_BUDGET_MS);
    if (!outcome.ok) {
      if (outcome.error instanceof ApiProblem) throw outcome.error;
      const provider = sender === 'google' ? 'Google' : 'Microsoft';
      throw new ApiProblem(502, 'EMAIL_SEND_FAILED', `${provider} did not accept the test email. Nothing was sent; try again in a moment.`);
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
