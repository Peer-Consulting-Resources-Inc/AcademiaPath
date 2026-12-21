/**
 * AP-MAIL-01: email as a second notification channel. Dormant until an administrator connects Google with the optional
 * gmail.send permission, or (AP-MAIL-02) Microsoft with the optional Mail.Send permission, and turns "Email
 * notifications" on: until then nothing is queued and nothing is sent.
 *
 * Queuing happens in `notifyUsers`, in the transaction that records the in-app notification, so an email exists exactly
 * when its event committed. Each person's email preference for the type applies (`notification_preferences`, channel
 * `email`; sparse, with the defaults below). Only active accounts whose address is not in a reserved domain are queued,
 * so synthetic and test data never sends. Deadline reminders stay in-app only: they are created when the student opens
 * their notifications (there is no scheduler), so there is no moment at which to email them.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { emailOutbox, emailSettings, googleMeetConnection, microsoftTeamsConnection, notificationPreferences, users } from '../../db/schema/index.js';
import { SCOPE_GMAIL_SEND } from '../../integrations/google-meet/google.js';
import type { NotificationEvent, NotificationType } from '../notify.js';
import { EMAIL_DATA_KEYS } from './content.js';
import { isPlainAddress } from './mime.js';

type Executor = Pick<Database, 'insert' | 'update' | 'select' | 'delete'>;
export type EmailStatus = 'not_granted' | 'off' | 'on';
/** AP-MAIL-02: the account email is sent from: the Google connection (gmail.send) or the Microsoft one (Mail.Send). */
export type EmailSender = 'google' | 'microsoft';
export const EMAIL_SENDERS: readonly EmailSender[] = ['google', 'microsoft'];
/** Which providers the server has settings for (unknown inside a notification's transaction: then the database decides). */
export type SendersConfigured = Record<EmailSender, boolean>;
export const MAIL_SEND_SCOPE = 'Mail.Send';

/** Emailed unless the person turned them off. Every other type is emailed only when the person turned it on. */
export const EMAIL_DEFAULT_ON: ReadonlySet<NotificationType> = new Set(['announcement', 'grade_released', 'live_class', 'course_added']);
/** Never emailed: deadline reminders are created on demand when the student opens notifications (no scheduler). */
export const NEVER_EMAILED: ReadonlySet<NotificationType> = new Set(['deadline_reminder']);
export const emailDefault = (type: NotificationType) => EMAIL_DEFAULT_ON.has(type);

/** RFC 2606 / RFC 6761 names: example.com/.net/.org and the .test, .invalid, .localhost and .example top-level domains. */
const RESERVED_DOMAINS = ['example.com', 'example.net', 'example.org'];
const RESERVED_TLDS = ['test', 'invalid', 'localhost', 'example'];
export function isReservedAddress(address: string): boolean {
  const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase().replace(/\.$/, '');
  if (!domain) return true;
  if (RESERVED_DOMAINS.some((name) => domain === name || domain.endsWith(`.${name}`))) return true;
  const tld = domain.slice(domain.lastIndexOf('.') + 1);
  return domain === 'localhost' || RESERVED_TLDS.includes(tld);
}
/** An address email may be sent to. */
export const isDeliverable = (address: string) => isPlainAddress(address) && !isReservedAddress(address);

/**
 * The accounts that can send now: connected (not "reconnect needed") and granted their send permission (Google:
 * gmail.send; Microsoft: Mail.Send), and, when known, configured on this server.
 */
export async function sendersAvailable(tx: Pick<Database, 'select'>, configured?: SendersConfigured): Promise<Record<EmailSender, boolean>> {
  const [google] = await tx
    .select({ id: googleMeetConnection.id })
    .from(googleMeetConnection)
    .where(and(eq(googleMeetConnection.id, 1), eq(googleMeetConnection.status, 'connected'), sql`${SCOPE_GMAIL_SEND} = ANY(${googleMeetConnection.scopes})`));
  const [microsoft] = await tx
    .select({ id: microsoftTeamsConnection.id })
    .from(microsoftTeamsConnection)
    .where(
      and(
        eq(microsoftTeamsConnection.id, 1),
        eq(microsoftTeamsConnection.status, 'connected'),
        sql`EXISTS (SELECT 1 FROM unnest(${microsoftTeamsConnection.scopes}) AS granted(scope) WHERE lower(granted.scope) = ${MAIL_SEND_SCOPE.toLowerCase()})`,
      ),
    );
  return { google: Boolean(google) && (configured?.google ?? true), microsoft: Boolean(microsoft) && (configured?.microsoft ?? true) };
}

async function settings(tx: Pick<Database, 'select'>) {
  const [row] = await tx.select({ enabled: emailSettings.enabled, sender: emailSettings.sender }).from(emailSettings).where(eq(emailSettings.id, 1));
  return { enabled: row?.enabled ?? false, sender: (row?.sender as EmailSender | null | undefined) ?? null };
}

/**
 * The account email goes out from: the one an administrator chose (or that was kept when email was turned on) while it
 * can send; with none chosen, whichever can send, Google first. Null: none can (email "not granted").
 */
export async function effectiveSender(tx: Pick<Database, 'select'>, configured?: SendersConfigured): Promise<EmailSender | null> {
  const [available, { sender }] = await Promise.all([sendersAvailable(tx, configured), settings(tx)]);
  if (sender) return available[sender] ? sender : null;
  return available.google ? 'google' : available.microsoft ? 'microsoft' : null;
}

/** Whether an account can send email (the chosen one, or any when none is chosen). */
export async function emailGranted(tx: Pick<Database, 'select'>, configured?: SendersConfigured): Promise<boolean> {
  return (await effectiveSender(tx, configured)) !== null;
}

export async function emailSwitchOn(tx: Pick<Database, 'select'>): Promise<boolean> {
  return (await settings(tx)).enabled;
}

/**
 * Not granted (no account can send: no settings on the server, no connection, a connection that must be connected again,
 * no send permission, or the chosen account lost it), off (granted, switch off) or on.
 */
export async function emailStatus(tx: Pick<Database, 'select'>, configured: SendersConfigured): Promise<EmailStatus> {
  if (!(await emailGranted(tx, configured))) return 'not_granted';
  return (await emailSwitchOn(tx)) ? 'on' : 'off';
}

/** Which providers this server is configured for. */
export const sendersConfigured = (config: { googleMeet: unknown; microsoftTeams: unknown }): SendersConfigured => ({ google: Boolean(config.googleMeet), microsoft: Boolean(config.microsoftTeams) });

/** Whether notifications queue emails now (switch on and an account can send). */
export async function emailQueueOpen(tx: Pick<Database, 'select'>): Promise<boolean> {
  return (await emailSwitchOn(tx)) && (await emailGranted(tx));
}

/** The display values an email may use; everything else in the notification's data is dropped. */
export function emailData(data: Record<string, string>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const key of EMAIL_DATA_KEYS) if (typeof data[key] === 'string') kept[key] = data[key]!;
  return kept;
}

/**
 * Queues one event's email for those of `userIds` whose email preference for the type is on, who are active and whose
 * address is deliverable. One row per person and email key: a repeated event does not email again (a row still waiting
 * takes the new values, e.g. a rescheduled announcement's time). Returns how many rows were queued or refreshed.
 */
export async function enqueueEmails(tx: Pick<Database, 'insert' | 'select'>, userIds: string[], event: NotificationEvent, link: string, options: { keepExisting?: boolean } = {}): Promise<number> {
  if (!userIds.length || NEVER_EMAILED.has(event.type)) return 0;
  const preference = sql`(SELECT ${notificationPreferences.enabled} FROM ${notificationPreferences}
    WHERE ${notificationPreferences.userId} = ${users.id} AND ${notificationPreferences.type} = ${event.type} AND ${notificationPreferences.channel} = 'email')`;
  const rows = await tx
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(and(inArray(users.id, userIds), eq(users.isActive, true), sql`coalesce(${preference}, ${emailDefault(event.type)})`));
  const recipients = rows.filter((row) => isDeliverable(row.email));
  if (!recipients.length) return 0;
  const data = emailData(event.data);
  const insert = tx.insert(emailOutbox).values(
    recipients.map((row) => ({
      userId: row.id,
      dedupeKey: event.emailKey ?? event.dedupeKey,
      type: event.type,
      courseId: event.courseId,
      entityId: event.entityId,
      data,
      link,
      notBefore: event.availableAt ?? event.at,
      createdAt: event.at,
    })),
  );
  if (options.keepExisting) {
    await insert.onConflictDoNothing({ target: [emailOutbox.userId, emailOutbox.dedupeKey] });
  } else {
    await insert.onConflictDoUpdate({
      target: [emailOutbox.userId, emailOutbox.dedupeKey],
      set: { data: sql`excluded.data`, link: sql`excluded.link`, notBefore: sql`excluded.not_before`, courseId: sql`excluded.course_id`, entityId: sql`excluded.entity_id` },
      setWhere: sql`${emailOutbox.status} = 'queued'`,
    });
  }
  return recipients.length;
}

/** The event no longer applies (withdrawn notification): its emails still waiting are dropped. Sent ones stay recorded. */
export async function cancelQueuedEmails(tx: Executor, dedupeKey: string): Promise<void> {
  await tx.delete(emailOutbox).where(and(eq(emailOutbox.dedupeKey, dedupeKey), eq(emailOutbox.status, 'queued')));
}

/** AP-MAIL-02: the account email is tied to: the one chosen (or kept when email was turned on), else the default. */
export async function senderInUse(tx: Pick<Database, 'select'>, configured?: SendersConfigured): Promise<EmailSender | null> {
  return (await settings(tx)).sender ?? (await effectiveSender(tx, configured));
}

/**
 * AP-MAIL-02: an account is being disconnected or lost its send permission. Unless email is tied to the other account
 * (`tiedTo`, read before the change), email stops exactly as in AP-MAIL-01 and the choice of this account is forgotten:
 * the other account, when it can send, is then offered by default, with email off until an administrator turns it on.
 */
export async function stopEmailIfSender(tx: Executor, sender: EmailSender, tiedTo: EmailSender | null, at: Date): Promise<void> {
  if (tiedTo && tiedTo !== sender) return;
  await stopEmail(tx, at);
  await tx.update(emailSettings).set({ sender: null }).where(and(eq(emailSettings.id, 1), eq(emailSettings.sender, sender)));
}

/** Email stops: the switch goes off and every email still waiting is dropped (switched off, disconnected, permission gone). */
export async function stopEmail(tx: Executor, at: Date, userId: string | null = null): Promise<void> {
  await tx
    .insert(emailSettings)
    .values({ id: 1, enabled: false, updatedByUserId: userId, updatedAt: at })
    .onConflictDoUpdate({ target: emailSettings.id, set: { enabled: false, updatedByUserId: userId, updatedAt: at } });
  await tx.delete(emailOutbox).where(eq(emailOutbox.status, 'queued'));
}

/**
 * Turns email on (the caller checked the permission). The account it goes out from is kept from then on, so connecting
 * another account later never changes the sender silently.
 */
export async function startEmail(tx: Executor, at: Date, userId: string, sender: EmailSender): Promise<void> {
  await tx
    .insert(emailSettings)
    .values({ id: 1, enabled: true, sender, updatedByUserId: userId, updatedAt: at })
    .onConflictDoUpdate({ target: emailSettings.id, set: { enabled: true, sender, updatedByUserId: userId, updatedAt: at } });
}

/** AP-MAIL-02: an administrator chooses the account email goes out from (the caller checked it can send). */
export async function chooseSender(tx: Executor, sender: EmailSender, at: Date, userId: string): Promise<void> {
  await tx
    .insert(emailSettings)
    .values({ id: 1, enabled: false, sender, updatedByUserId: userId, updatedAt: at })
    .onConflictDoUpdate({ target: emailSettings.id, set: { sender, updatedByUserId: userId, updatedAt: at } });
}

/** Emails waiting now (due, not yet sent) and emails that failed three times. */
export async function outboxCounts(tx: Pick<Database, 'select'>, at: Date): Promise<{ waiting: number; failed: number }> {
  const [row] = await tx
    .select({
      waiting: sql<number>`count(*) FILTER (WHERE ${emailOutbox.status} = 'queued' AND ${emailOutbox.notBefore} <= ${at.toISOString()}::timestamptz)::int`,
      failed: sql<number>`count(*) FILTER (WHERE ${emailOutbox.status} = 'failed')::int`,
    })
    .from(emailOutbox)
    .where(inArray(emailOutbox.status, ['queued', 'failed']));
  return { waiting: row?.waiting ?? 0, failed: row?.failed ?? 0 };
}
