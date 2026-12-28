/**
 * AP-MEET-03: the live-class platform boundary. An administrator chooses the platform new teaching sessions use (Google
 * Meet, Microsoft Teams, Zoom or another platform); Zoom and "other" are a pasted meeting link (nothing automatic), the
 * other two are providers behind one interface: connect and callback, status, disconnect, and for a class its meeting
 * (create, update, cancel) and recordings (import on visit, check now). Each class remembers the platform it was created
 * with (`calendar_event_platforms`) and keeps the meeting its provider created, so switching platforms never breaks
 * existing classes: their join link, updates, cancellation and recordings go to the provider that holds their meeting.
 * AP-MEET-04: a provider holds the institution account and people's own ones; each class also remembers which of them
 * hosts it (accounts.ts).
 */
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { RecordingView } from '../../calendar/recordings.js';
import type { Database } from '../../db/client.js';
import { calendarEventPlatforms, liveClassSettings, type calendarEvents } from '../../db/schema/index.js';
import { ApiProblem } from '../../http/errors.js';
import type { PersonalAccount } from './accounts.js';

export const LIVE_PLATFORMS = ['google_meet', 'microsoft_teams', 'zoom', 'other'] as const;
export type LivePlatform = (typeof LIVE_PLATFORMS)[number];
export type ConnectedPlatform = 'google_meet' | 'microsoft_teams';
export type ProviderStatus = 'not_configured' | 'disconnected' | 'connected' | 'reconnect_needed';
export type LiveContext = Pick<FastifyInstance, 'config' | 'db' | 'now' | 'log'>;
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type EventRecord = typeof calendarEvents.$inferSelect;
export type AuditChange = { before: Record<string, unknown> | null; after: Record<string, unknown> | null };
export type RecordingCheck = { result: 'checked' | 'not_ended' | 'window_closed'; imported: number; items: RecordingView[] };
type Who = { userId: string; sessionId: string; isAdministrator: boolean };
type Owner = { userId: string; sessionId: string; canSchedule: boolean };

export interface LiveClassProvider {
  readonly platform: ConnectedPlatform;
  /** The connection as it stands (never a token). */
  status(ctx: LiveContext): Promise<ProviderStatus>;
  /**
   * The provider's authorization URL for a sign-in session (PKCE, hashed single-use state): an administrator connecting
   * the institution account or, with `personal` (AP-MEET-04), a person connecting their own, for meetings only.
   */
  startAuthorization(ctx: LiveContext, who: { userId: string; sessionId: string; origin: string | undefined }, personal?: boolean): Promise<string>;
  /** The provider sent the administrator back: the result shown on the Integrations page, and what to audit. */
  completeAuthorization(ctx: LiveContext, who: Who | null, query: Record<string, unknown>): Promise<{ result: string; audit: AuditChange | null }>;
  /** Deletes the stored grant (revoked at the provider when it can be); the response body and what to audit. */
  disconnect(ctx: LiveContext): Promise<{ response: Record<string, unknown>; audit: AuditChange | null }>;
  /** AP-MEET-04: the provider sent a person back who was connecting their own account. */
  completePersonal(ctx: LiveContext, who: Owner | null, query: Record<string, unknown>): Promise<{ result: string; account?: PersonalAccount }>;
  /** AP-MEET-04: a person's own account was deleted here; its grant is given back to the provider when that is possible. */
  forgetPersonal(ctx: LiveContext, removed: PersonalAccount): Promise<void>;
  /** AP-MEET-04: whether the account allowed reading its meetings' recordings. */
  recordingsAllowed(account: PersonalAccount): boolean;
  /** The events among `eventIds` that have a meeting created by this provider. */
  meetingsOf(reader: Pick<Database, 'select'>, eventIds: readonly string[]): Promise<Set<string>>;
  /**
   * Creates the class's meeting (the class is locked in `tx`) on the person's own connected account, else on the
   * institution's; its join link, or null when nothing changes.
   */
  createMeeting(ctx: LiveContext, tx: Transaction, event: EventRecord, by: { request: FastifyRequest; userId: string; at: Date }): Promise<{ joinUrl: string } | null>;
  /** The class changed (title, times): its meeting follows. */
  updateMeeting(ctx: LiveContext, tx: Transaction, previous: EventRecord, event: EventRecord): Promise<void>;
  /** The class was cancelled or deleted: its meeting is cancelled at the provider. */
  cancelMeeting(ctx: LiveContext, tx: Transaction, event: EventRecord): Promise<void>;
  /** On a page load by anyone who may see the class: recordings of its meeting are imported (throttled); never throws. */
  importRecordingsOnVisit(ctx: LiveContext, events: readonly EventRecord[]): Promise<void>;
  /** "Check for recordings now" (staff). */
  checkRecordingsNow(ctx: LiveContext, event: EventRecord): Promise<RecordingCheck>;
}

/** The platform new sessions use; no row means Google Meet (today's behaviour). */
export async function currentPlatform(reader: Pick<Database, 'select'>): Promise<LivePlatform> {
  const [row] = await reader.select({ platform: liveClassSettings.platform }).from(liveClassSettings).where(eq(liveClassSettings.id, 1));
  return (row?.platform as LivePlatform | undefined) ?? 'google_meet';
}

export async function savePlatform(writer: Pick<Database, 'insert'>, platform: LivePlatform, userId: string, at: Date): Promise<void> {
  await writer
    .insert(liveClassSettings)
    .values({ id: 1, platform, updatedByUserId: userId, updatedAt: at })
    .onConflictDoUpdate({ target: liveClassSettings.id, set: { platform, updatedByUserId: userId, updatedAt: at } });
}

/**
 * AP-REBUILD-01: how a recording found at Google or Microsoft reaches the students of a published class: by itself (the
 * default; no row) or once staff publish it. Recordings staff add by hand are always visible.
 */
export const RECORDINGS_VISIBILITY = ['automatic', 'after_publish'] as const;
export type RecordingsVisibility = (typeof RECORDINGS_VISIBILITY)[number];
export async function recordingsVisibility(reader: Pick<Database, 'select'>): Promise<RecordingsVisibility> {
  const [row] = await reader.select({ value: liveClassSettings.recordingsVisibility }).from(liveClassSettings).where(eq(liveClassSettings.id, 1));
  return (row?.value as RecordingsVisibility | undefined) ?? 'automatic';
}

export async function saveRecordingsVisibility(writer: Pick<Database, 'insert'>, value: RecordingsVisibility, userId: string, at: Date): Promise<void> {
  const values = { recordingsVisibility: value, updatedByUserId: userId, updatedAt: at };
  await writer
    .insert(liveClassSettings)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: liveClassSettings.id, set: values });
}

/** The platform a class was created with (null for older classes, which follow the current setting). */
export async function platformOfClass(reader: Pick<Database, 'select'>, eventId: string): Promise<LivePlatform | null> {
  const [row] = await reader.select({ platform: calendarEventPlatforms.platform }).from(calendarEventPlatforms).where(eq(calendarEventPlatforms.eventId, eventId));
  return (row?.platform as LivePlatform | undefined) ?? null;
}

/** Records the platform of a class (a course teaching session). */
export async function recordPlatformOfClass(writer: Pick<Database, 'insert'>, event: Pick<EventRecord, 'id' | 'courseId'>, platform: LivePlatform): Promise<void> {
  if (!event.courseId) return;
  await writer
    .insert(calendarEventPlatforms)
    .values({ eventId: event.id, courseId: event.courseId, platform })
    .onConflictDoUpdate({ target: calendarEventPlatforms.eventId, set: { platform } });
}

const LABELS: Record<LivePlatform, string> = { google_meet: 'Google Meet', microsoft_teams: 'Microsoft Teams', zoom: 'Zoom', other: 'another platform' };
export const platformMismatch = (platform: LivePlatform) =>
  new ApiProblem(409, 'PLATFORM_MISMATCH', `This class uses ${LABELS[platform]}; its meeting cannot be created on another platform.`);
