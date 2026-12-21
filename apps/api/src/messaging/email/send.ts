/**
 * AP-MAIL-01: sends queued notification emails as the connected account email goes out from (AP-MAIL-02): Google through
 * Gmail (users.messages.send) or Microsoft through Graph sendMail (not kept in the account's Sent Items).
 *
 * Called after a write request committed (http hook, ~8 s budget, awaited) and by an administrator's "Send waiting
 * emails" (~20 s). Rows are claimed with a short lease (`FOR UPDATE SKIP LOCKED`), so concurrent requests never send the
 * same row. Claimed rows are grouped by email key and recipient language: one message per group and chunk of at most
 * 90 recipients, in Bcc with the sender in To; a message for one recipient goes To that person. Before sending, each
 * recipient is checked again (active, deliverable address, still has access to the course); rows that no longer qualify
 * are dropped. A failed message leaves its rows queued for a later try, up to three attempts, then `failed`. Only a
 * sanitized error (kind, HTTP status, the provider's error code) is stored or logged: never a token, address, body or raw
 * answer. Nothing is sent while email is off or no account can send.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { emailOutbox, users } from '../../db/schema/index.js';
import { type MeetContext, withAccessToken } from '../../integrations/google-meet/connection.js';
import { GoogleRequestError, sendGmailMessage } from '../../integrations/google-meet/google.js';
import { withTeamsToken } from '../../integrations/microsoft-teams/connection.js';
import { MicrosoftRequestError, sendMail } from '../../integrations/microsoft-teams/graph.js';
import { ApiProblem } from '../../http/errors.js';
import type { NotificationType } from '../notify.js';
import { renderNotificationEmail, type EmailContent, type EmailLocale } from './content.js';
import { buildMime, chunk, toRaw } from './mime.js';
import { type EmailSender, effectiveSender, emailSwitchOn, isDeliverable, sendersConfigured } from './outbox.js';

export const MAX_ATTEMPTS = 3;
const LEASE_MS = 60_000;
const CLAIM = 450;
export const AFTER_REQUEST_BUDGET_MS = 8_000;
export const ADMIN_BUDGET_MS = 20_000;
export const SENDER_NAME = 'AcademiaPath';
export const SETTINGS_PATH = '/notifications/preferences';

export type SendReport = { sent: number; failed: number; waiting: number };
type Claimed = {
  id: string;
  dedupeKey: string;
  type: NotificationType;
  data: Record<string, string>;
  link: string;
  attempts: number;
  email: string;
  locale: EmailLocale;
  courseCode: string | null;
  courseTitle: string | null;
  eligible: boolean;
};

/** Safe to store and log: the failure's kind, HTTP status and the provider's error code (or an API problem code). */
export function sanitizeError(error: unknown): string {
  if (error instanceof GoogleRequestError || error instanceof MicrosoftRequestError) {
    return [error.kind, error.status, error.code].filter((part) => part !== null).join(' ').slice(0, 120);
  }
  if (error instanceof ApiProblem) return error.code.slice(0, 120);
  return 'internal';
}

/** The web app's address that emails link to (the first allowed web origin, as for the Google redirect URI). */
export const webBase = (ctx: Pick<MeetContext, 'config'>) => ctx.config.allowedOrigins[0] ?? '';

/** Claims due rows that nobody else is sending (lease), oldest first; rows this run already tried are left alone. */
async function claim(ctx: MeetContext, now: Date, tried: ReadonlySet<string>): Promise<Claimed[]> {
  const at = now.toISOString();
  const lease = new Date(now.getTime() + LEASE_MS).toISOString();
  const skip = tried.size ? sql`AND id NOT IN (${sql.join([...tried].map((id) => sql`${id}::uuid`), sql`, `)})` : sql``;
  const rows = await ctx.db.execute<{ id: string }>(sql`
    UPDATE ${emailOutbox} SET locked_until = ${lease}::timestamptz
    WHERE id IN (
      SELECT id FROM ${emailOutbox}
      WHERE status = 'queued' AND not_before <= ${at}::timestamptz AND (locked_until IS NULL OR locked_until <= ${at}::timestamptz) ${skip}
      ORDER BY not_before, created_at, id
      LIMIT ${CLAIM}
      FOR UPDATE SKIP LOCKED)
    RETURNING id`);
  const ids = rows.rows.map((row) => row.id);
  if (!ids.length) return [];
  const details = await ctx.db.execute<{
    id: string;
    dedupe_key: string;
    type: NotificationType;
    data: Record<string, string>;
    link: string;
    attempts: number;
    email: string;
    preferred_locale: EmailLocale;
    course_code: string | null;
    course_title: string | null;
    eligible: boolean;
  }>(sql`
    SELECT o.id, o.dedupe_key, o.type, o.data, o.link, o.attempts, u.email, u.preferred_locale, c.code AS course_code, c.title AS course_title,
      (u.is_active AND (o.course_id IS NULL OR EXISTS (
        SELECT 1 FROM enrollments e WHERE e.course_id = o.course_id AND e.user_id = o.user_id AND e.status = 'active'
          AND (c.status = 'published' OR e.role <> 'student')))) AS eligible
    FROM ${emailOutbox} o
    JOIN ${users} u ON u.id = o.user_id
    LEFT JOIN courses c ON c.id = o.course_id
    WHERE o.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`);
  return details.rows.map((row) => ({
    id: row.id,
    dedupeKey: row.dedupe_key,
    type: row.type,
    data: row.data ?? {},
    link: row.link,
    attempts: Number(row.attempts),
    email: row.email,
    locale: row.preferred_locale === 'en' ? 'en' : 'es',
    courseCode: row.course_code,
    courseTitle: row.course_title,
    eligible: Boolean(row.eligible) && isDeliverable(row.email),
  }));
}

async function release(ctx: MeetContext, ids: string[]) {
  if (ids.length) await ctx.db.update(emailOutbox).set({ lockedUntil: null }).where(and(inArray(emailOutbox.id, ids), eq(emailOutbox.status, 'queued')));
}

async function markSent(ctx: MeetContext, rows: Claimed[], at: Date) {
  await ctx.db
    .update(emailOutbox)
    .set({ status: 'sent', sentAt: at, lockedUntil: null, lastError: null, attempts: sql`${emailOutbox.attempts} + 1` })
    .where(inArray(emailOutbox.id, rows.map((row) => row.id)));
}

/** A failed try: queued again, or `failed` after the third. Returns how many failed for good. */
async function markFailed(ctx: MeetContext, rows: Claimed[], error: string): Promise<number> {
  const ids = rows.map((row) => row.id);
  await ctx.db
    .update(emailOutbox)
    .set({
      attempts: sql`least(${emailOutbox.attempts} + 1, ${MAX_ATTEMPTS})`,
      status: sql`CASE WHEN ${emailOutbox.attempts} + 1 >= ${MAX_ATTEMPTS} THEN 'failed' ELSE 'queued' END`,
      lastError: error,
      lockedUntil: null,
    })
    .where(inArray(emailOutbox.id, ids));
  return rows.filter((row) => row.attempts + 1 >= MAX_ATTEMPTS).length;
}

type Outcome = { ok: true } | { ok: false; error: unknown; stop: boolean };

/** One message: its recipients (at most 90), what it says and in which language. */
export type OutgoingEmail = { recipients: string[]; content: EmailContent; locale: EmailLocale };

/**
 * AP-MAIL-02: sends one message as the connected account of one provider, with a valid access token (refreshed once on
 * 401). A refusal is returned, not thrown, so it counts against these rows only; a lost or unreadable grant stops the run.
 */
type Transport = (ctx: MeetContext, email: OutgoingEmail, timeoutMs: number) => Promise<Outcome>;

/** Several recipients go in Bcc with the account itself in To; one recipient goes To that person. */
const addressing = (account: string, recipients: string[]) => (recipients.length === 1 ? { to: recipients, bcc: [] } : { to: [account], bcc: recipients });
const requestTimeout = (configured: number, budget: number) => Math.max(1_000, Math.min(configured, budget));

async function deliver(ctx: MeetContext, provider: string, send: (refused: (error: unknown) => void) => Promise<void>): Promise<Outcome> {
  let failure: unknown = null;
  try {
    await send((error) => {
      failure = error;
    });
  } catch (error) {
    return { ok: false, error, stop: true };
  }
  if (failure) {
    ctx.log.warn({ email: { step: 'send', error: sanitizeError(failure) } }, `Email: ${provider} did not accept a message`);
    return { ok: false, error: failure, stop: false };
  }
  return { ok: true };
}

/** Gmail users.messages.send: the message as MIME (`raw`), From "AcademiaPath" <the account>. */
const gmail: Transport = (ctx, email, timeoutMs) =>
  deliver(ctx, 'Gmail', async (refused) => {
    const meet = ctx.config.googleMeet!;
    await withAccessToken(ctx, 'email send', async (token, connection) => {
      try {
        const raw = toRaw(
          buildMime({
            fromName: SENDER_NAME,
            from: connection.accountEmail,
            ...addressing(connection.accountEmail, email.recipients),
            subject: email.content.subject,
            text: email.content.text,
            html: email.content.html,
            language: email.locale,
          }),
        );
        await sendGmailMessage({ ...meet, timeoutMs: requestTimeout(meet.timeoutMs, timeoutMs) }, token, raw);
      } catch (error) {
        if (error instanceof GoogleRequestError && error.kind === 'unauthorized') throw error;
        refused(error);
      }
    });
  });

/** Graph sendMail as the connected Microsoft account: the HTML part (its `lang` gives the language). */
const microsoft: Transport = (ctx, email, timeoutMs) =>
  deliver(ctx, 'Microsoft', async (refused) => {
    const teams = ctx.config.microsoftTeams!;
    await withTeamsToken(ctx, 'email send', async (token, connection) => {
      try {
        await sendMail({ ...teams, timeoutMs: requestTimeout(teams.timeoutMs, timeoutMs) }, token, {
          subject: email.content.subject,
          html: email.content.html,
          ...addressing(connection.accountEmail, email.recipients),
        });
      } catch (error) {
        if (error instanceof MicrosoftRequestError && error.kind === 'unauthorized') throw error;
        refused(error);
      }
    });
  });

const TRANSPORTS: Record<EmailSender, Transport> = { google: gmail, microsoft };

/** Sends one message as the account email goes out from. */
export const sendOne = (ctx: MeetContext, sender: EmailSender, email: OutgoingEmail, timeoutMs: number): Promise<Outcome> => TRANSPORTS[sender](ctx, email, timeoutMs);

/** Sends what is waiting until the budget is spent. Never throws for Google or Microsoft failures. */
export async function sendQueuedEmails(ctx: MeetContext, budgetMs: number): Promise<SendReport> {
  const report: SendReport = { sent: 0, failed: 0, waiting: 0 };
  const sender = await effectiveSender(ctx.db, sendersConfigured(ctx.config));
  if (!sender || !(await emailSwitchOn(ctx.db))) return report;
  const deadline = Date.now() + budgetMs;
  const base = webBase(ctx);
  const timeZone = ctx.config.institution.timeZone;
  // A row is tried at most once per run: a failed one waits for a later request (or "Send waiting emails").
  const tried = new Set<string>();
  outer: while (Date.now() < deadline) {
    const claimed = await claim(ctx, ctx.now(), tried);
    if (!claimed.length) break;
    for (const row of claimed) tried.add(row.id);
    const dropped = claimed.filter((row) => !row.eligible);
    if (dropped.length) await ctx.db.delete(emailOutbox).where(inArray(emailOutbox.id, dropped.map((row) => row.id)));
    const groups = new Map<string, Claimed[]>();
    for (const row of claimed) {
      if (!row.eligible) continue;
      const key = JSON.stringify([row.dedupeKey, row.locale, row.type, row.link, row.courseCode, row.courseTitle, row.data]);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const pending = [...groups.values()].flatMap((rows) => chunk(rows));
    for (let index = 0; index < pending.length; index += 1) {
      const rows = pending[index]!;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        await release(ctx, pending.slice(index).flat().map((row) => row.id));
        break outer;
      }
      const first = rows[0]!;
      const content = renderNotificationEmail({
        type: first.type,
        locale: first.locale,
        data: first.data,
        course: first.courseCode && first.courseTitle ? { code: first.courseCode, title: first.courseTitle } : null,
        link: `${base}${first.link}`,
        settingsLink: `${base}${SETTINGS_PATH}`,
        timeZone,
      });
      const outcome = await sendOne(ctx, sender, { recipients: rows.map((row) => row.email), content, locale: first.locale }, remaining);
      if (outcome.ok) {
        await markSent(ctx, rows, ctx.now());
        report.sent += rows.length;
        continue;
      }
      report.failed += await markFailed(ctx, rows, sanitizeError(outcome.error));
      if (outcome.stop) {
        await release(ctx, pending.slice(index + 1).flat().map((row) => row.id));
        break outer;
      }
    }
  }
  const [waiting] = await ctx.db
    .select({ count: sql<number>`count(*)::int` })
    .from(emailOutbox)
    .where(and(eq(emailOutbox.status, 'queued'), sql`${emailOutbox.notBefore} <= ${ctx.now().toISOString()}::timestamptz`));
  report.waiting = waiting?.count ?? 0;
  return report;
}

/** Cheap check after a write request: is any email due and not being sent by another request? */
export async function emailsDue(ctx: Pick<MeetContext, 'db' | 'now'>): Promise<boolean> {
  const at = ctx.now().toISOString();
  const rows = await ctx.db.execute(sql`
    SELECT 1 FROM ${emailOutbox}
    WHERE status = 'queued' AND not_before <= ${at}::timestamptz AND (locked_until IS NULL OR locked_until <= ${at}::timestamptz)
    LIMIT 1`);
  return rows.rows.length > 0;
}
