/**
 * AP-MEET-04: whose account hosts a live class. The institution account ("shared", connected by an administrator) or the
 * own account of the person who created the meeting ("personal", `personal_meeting_accounts`). Each class remembers it
 * (`calendar_event_meeting_hosts`; no row: created before this feature, on the institution account), so its updates,
 * cancellation and recordings always use that account. When a person disconnects their account, or an administrator
 * revokes it, its classes keep their join links and become link-only: nothing is updated or imported any more, also not
 * after connecting again.
 *
 * Database only: the providers (google-meet, microsoft-teams) talk to Google and Microsoft. A personal account is never
 * used for email (messaging/email reads the institution connections only).
 */
import { and, asc, count, eq, gt, inArray, lt, ne } from 'drizzle-orm';
import { COURSE_ROLE_PERMISSIONS, isAdministrator } from '../../auth/authorization.js';
import type { SafeUser } from '../../auth/types.js';
import type { Database } from '../../db/client.js';
import { calendarEventMeetingHosts, calendarEventMeetSpaces, calendarEvents, calendarEventTeamsMeetings, courseRoleEnum, courses, enrollments, googleMeetConnection, microsoftTeamsConnection, personalMeetingAccounts } from '../../db/schema/index.js';
import { ApiProblem } from '../../http/errors.js';
import type { ConnectedPlatform, EventRecord } from './provider.js';

type Reader = Pick<Database, 'select'>;
export type PersonalAccount = typeof personalMeetingAccounts.$inferSelect;
export type AccountRef = { kind: 'shared' } | { kind: 'personal'; id: string };
export type Host = AccountRef | { kind: 'link_only' };
export const SHARED: AccountRef = { kind: 'shared' };
/** One value per account, to group calls by account. */
export const accountKey = (ref: AccountRef) => (ref.kind === 'shared' ? 'shared' : ref.id);

export const linkOnly = () =>
  new ApiProblem(409, 'MEETING_LINK_ONLY', 'The account that hosted this class was disconnected. Its link still works, but recordings are no longer added automatically; paste a link instead.');
export const accountReconnectNeeded = () =>
  new ApiProblem(409, 'MEETING_ACCOUNT_RECONNECT_NEEDED', 'The personal account that hosts this class must be connected again by its owner (My meeting account). Until then, new classes use the institution account.');

// ---- The OAuth state says whose account is being connected ----

/**
 * Both kinds of connection use the same callback address. The state of a personal one starts with this mark: it is part
 * of the random state whose hash is stored, bound to the sign-in session, so it cannot be added, removed or guessed.
 */
const PERSONAL_STATE = 'personal.';
export const newState = (random: string, personal: boolean) => (personal ? `${PERSONAL_STATE}${random}` : random);
export const isPersonalState = (state: unknown) => typeof state === 'string' && state.startsWith(PERSONAL_STATE);

// ---- Who may connect one ----

const SCHEDULER_ROLES = courseRoleEnum.enumValues.filter((role) => COURSE_ROLE_PERMISSIONS[role].has('calendar.manage'));

/** People who can schedule classes: administrators, and whoever manages the calendar of at least one course. */
export async function canScheduleClasses(reader: Reader, user: Pick<SafeUser, 'id' | 'systemRole'>): Promise<boolean> {
  if (isAdministrator(user)) return true;
  const [row] = await reader
    .select({ id: enrollments.id })
    .from(enrollments)
    .where(and(eq(enrollments.userId, user.id), eq(enrollments.status, 'active'), inArray(enrollments.role, SCHEDULER_ROLES)))
    .limit(1);
  return Boolean(row);
}

// ---- Personal accounts ----

export async function personalAccountById(reader: Reader, id: string): Promise<PersonalAccount | null> {
  const [row] = await reader.select().from(personalMeetingAccounts).where(eq(personalMeetingAccounts.id, id));
  return row ?? null;
}

export async function personalAccountOf(reader: Reader, userId: string, platform: ConnectedPlatform): Promise<PersonalAccount | null> {
  const [row] = await reader
    .select()
    .from(personalMeetingAccounts)
    .where(and(eq(personalMeetingAccounts.userId, userId), eq(personalMeetingAccounts.platform, platform)));
  return row ?? null;
}

/**
 * The account a new meeting of this person is created on: their own while it is connected, else the institution's. In a
 * transaction, the own account cannot be disconnected until the class remembers it.
 */
export async function accountForNewMeeting(tx: Reader, userId: string, platform: ConnectedPlatform): Promise<AccountRef> {
  const [row] = await tx
    .select({ id: personalMeetingAccounts.id })
    .from(personalMeetingAccounts)
    .where(and(eq(personalMeetingAccounts.userId, userId), eq(personalMeetingAccounts.platform, platform), eq(personalMeetingAccounts.status, 'connected')))
    .for('key share');
  return row ? { kind: 'personal', id: row.id } : SHARED;
}

export type NewPersonalAccount = Omit<typeof personalMeetingAccounts.$inferInsert, 'id' | 'status'>;

/**
 * Stores a person's own account, or renews it when it is the account already connected (its classes stay with it). Null
 * when another account is connected: it must be disconnected first, so its classes are never dropped without a warning.
 */
export async function savePersonalAccount(db: Pick<Database, 'insert'>, values: NewPersonalAccount): Promise<PersonalAccount | null> {
  const { userId, platform, ...renewed } = values;
  const [row] = await db
    .insert(personalMeetingAccounts)
    .values({ userId, platform, ...renewed, status: 'connected' })
    .onConflictDoUpdate({
      target: [personalMeetingAccounts.userId, personalMeetingAccounts.platform],
      set: { ...renewed, status: 'connected' },
      setWhere: eq(personalMeetingAccounts.accountSubject, values.accountSubject),
    })
    .returning();
  return row ?? null;
}

/** Changes the tokens or status of an account, only while it still holds the same refresh token. */
export async function updatePersonalAccount(
  db: Pick<Database, 'update'>,
  id: string,
  refreshTokenEnc: string,
  values: Partial<Pick<PersonalAccount, 'refreshTokenEnc' | 'accessTokenEnc' | 'accessTokenExpiresAt' | 'status' | 'updatedAt'>>,
): Promise<PersonalAccount | null> {
  const [row] = await db
    .update(personalMeetingAccounts)
    .set(values)
    .where(and(eq(personalMeetingAccounts.id, id), eq(personalMeetingAccounts.refreshTokenEnc, refreshTokenEnc)))
    .returning();
  return row ?? null;
}

/** Whether an external account is still connected here, as the institution's or as anybody's own. */
export async function accountStillConnected(reader: Reader, platform: ConnectedPlatform, subject: string): Promise<boolean> {
  const [own] = await reader
    .select({ id: personalMeetingAccounts.id })
    .from(personalMeetingAccounts)
    .where(and(eq(personalMeetingAccounts.platform, platform), eq(personalMeetingAccounts.accountSubject, subject)))
    .limit(1);
  return Boolean(own) || (await sharedSubject(reader, platform)) === subject;
}

/** The institution account's id at the provider, while one is stored. */
async function sharedSubject(reader: Reader, platform: ConnectedPlatform): Promise<string | null> {
  const [row] =
    platform === 'google_meet'
      ? await reader.select({ subject: googleMeetConnection.accountSubject }).from(googleMeetConnection)
      : await reader.select({ subject: microsoftTeamsConnection.accountObjectId }).from(microsoftTeamsConnection);
  return row?.subject ?? null;
}

// ---- The host of a class ----

/** Records which account hosts the meeting just created for a class. */
export async function recordHost(tx: Pick<Database, 'insert'>, event: Pick<EventRecord, 'id' | 'courseId'>, platform: ConnectedPlatform, account: AccountRef, accountSubject: string): Promise<void> {
  const values = { platform, host: account.kind, personalAccountId: account.kind === 'personal' ? account.id : null, accountSubject };
  await tx
    .insert(calendarEventMeetingHosts)
    .values({ eventId: event.id, courseId: event.courseId!, ...values })
    .onConflictDoUpdate({ target: calendarEventMeetingHosts.eventId, set: values });
}

/** The host of each class; a class that is not in the map has its meeting on the institution account. */
export async function hostsOf(reader: Reader, eventIds: readonly string[]): Promise<Map<string, Host>> {
  if (!eventIds.length) return new Map();
  const rows = await reader
    .select({ eventId: calendarEventMeetingHosts.eventId, host: calendarEventMeetingHosts.host, accountId: calendarEventMeetingHosts.personalAccountId })
    .from(calendarEventMeetingHosts)
    .where(inArray(calendarEventMeetingHosts.eventId, [...eventIds]));
  return new Map(rows.map((row): [string, Host] => [row.eventId, row.host === 'shared' ? SHARED : row.accountId ? { kind: 'personal', id: row.accountId } : { kind: 'link_only' }]));
}

export const hostOf = async (reader: Reader, eventId: string): Promise<Host> => (await hostsOf(reader, [eventId])).get(eventId) ?? SHARED;

/**
 * AP-REBUILD-01: the email of the Microsoft account that organizes each class's Teams meeting, while it is connected (a
 * person's own or the institution's). A class whose meeting is on an account no longer connected here is left out.
 */
export async function teamsHostEmails(reader: Reader, eventIds: readonly string[]): Promise<Map<string, string>> {
  if (!eventIds.length) return new Map();
  const rows = await reader
    .select({ eventId: calendarEventMeetingHosts.eventId, host: calendarEventMeetingHosts.host, subject: calendarEventMeetingHosts.accountSubject, email: personalMeetingAccounts.accountEmail })
    .from(calendarEventMeetingHosts)
    .leftJoin(personalMeetingAccounts, eq(personalMeetingAccounts.id, calendarEventMeetingHosts.personalAccountId))
    .where(inArray(calendarEventMeetingHosts.eventId, [...eventIds]));
  const byEvent = new Map(rows.map((row) => [row.eventId, row]));
  const [shared] = await reader.select({ email: microsoftTeamsConnection.accountEmail, subject: microsoftTeamsConnection.accountObjectId }).from(microsoftTeamsConnection);
  return new Map(
    eventIds.flatMap((id): Array<[string, string]> => {
      const row = byEvent.get(id);
      const email = row?.host === 'personal' ? row.email : shared && (!row || row.subject === shared.subject) ? shared.email : null;
      return email ? [[id, email]] : [];
    }),
  );
}

export type HostedClass = { eventId: string; title: string; startsAt: Date; timeZone: string; course: { id: string; code: string; title: string } };
const UPCOMING_LISTED = 50;

/** The classes an account still has to host (not cancelled, not ended), soonest first: those that would become link-only. */
export async function upcomingClassesOf(reader: Reader, accountId: string, now: Date): Promise<{ upcomingCount: number; upcomingClasses: HostedClass[] }> {
  const upcoming = and(eq(calendarEventMeetingHosts.personalAccountId, accountId), ne(calendarEvents.status, 'cancelled'), gt(calendarEvents.endsAt, now));
  const [{ n } = { n: 0 }] = await reader
    .select({ n: count() })
    .from(calendarEventMeetingHosts)
    .innerJoin(calendarEvents, eq(calendarEvents.id, calendarEventMeetingHosts.eventId))
    .where(upcoming);
  if (!n) return { upcomingCount: 0, upcomingClasses: [] };
  const upcomingClasses = await reader
    .select({ eventId: calendarEvents.id, title: calendarEvents.title, startsAt: calendarEvents.startsAt, timeZone: calendarEvents.timeZone, course: { id: courses.id, code: courses.code, title: courses.title } })
    .from(calendarEventMeetingHosts)
    .innerJoin(calendarEvents, eq(calendarEvents.id, calendarEventMeetingHosts.eventId))
    .innerJoin(courses, eq(courses.id, calendarEventMeetingHosts.courseId))
    .where(upcoming)
    .orderBy(asc(calendarEvents.startsAt), asc(calendarEvents.id))
    .limit(UPCOMING_LISTED);
  return { upcomingCount: n, upcomingClasses };
}

// ---- Two classes at the same time on one account ----

/** null: a class whose own account was disconnected (its meeting is still on it). */
export type HostedOn = 'own' | 'shared' | 'other' | null;

/**
 * Which account hosts a class (or would host one this person creates now) and its id at the provider; null when none
 * does: a platform with a pasted link, or no connected account.
 */
export async function hostingAccount(
  reader: Reader,
  userId: string,
  target: { platform: ConnectedPlatform; eventId: string | null },
): Promise<{ hostedOn: HostedOn; subject: string } | null> {
  if (target.eventId) {
    const [host] = await reader.select().from(calendarEventMeetingHosts).where(eq(calendarEventMeetingHosts.eventId, target.eventId));
    if (host?.host === 'personal') {
      const account = host.personalAccountId ? await personalAccountById(reader, host.personalAccountId) : null;
      return { hostedOn: account && (account.userId === userId ? 'own' : 'other'), subject: host.accountSubject };
    }
    const subject = host?.accountSubject ?? (await sharedSubject(reader, target.platform));
    return subject ? { hostedOn: 'shared', subject } : null;
  }
  const own = await personalAccountOf(reader, userId, target.platform);
  if (own?.status === 'connected') return { hostedOn: 'own', subject: own.accountSubject };
  const subject = await sharedSubject(reader, target.platform);
  return subject ? { hostedOn: 'shared', subject } : null;
}

const sameLink = (a: string, b: string) => {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return a === b;
  }
};

/** Whether another class (any course, not cancelled) uses a meeting on the same account during [startsAt, endsAt). */
export async function overlapsOnAccount(
  reader: Reader,
  account: { platform: ConnectedPlatform; subject: string },
  time: { startsAt: Date; endsAt: Date },
  exceptEventId: string | null,
): Promise<boolean> {
  const during = and(ne(calendarEvents.status, 'cancelled'), lt(calendarEvents.startsAt, time.endsAt), gt(calendarEvents.endsAt, time.startsAt), exceptEventId ? ne(calendarEvents.id, exceptEventId) : undefined);
  const columns = { joinUrl: calendarEvents.joinUrl, subject: calendarEventMeetingHosts.accountSubject };
  const onEvent = eq(calendarEventMeetingHosts.eventId, calendarEvents.id);
  const classes =
    account.platform === 'google_meet'
      ? await reader
          .select({ ...columns, meetingUrl: calendarEventMeetSpaces.meetingUri })
          .from(calendarEvents)
          .innerJoin(calendarEventMeetSpaces, eq(calendarEventMeetSpaces.eventId, calendarEvents.id))
          .leftJoin(calendarEventMeetingHosts, onEvent)
          .where(during)
      : await reader
          .select({ ...columns, meetingUrl: calendarEventTeamsMeetings.joinUrl })
          .from(calendarEvents)
          .innerJoin(calendarEventTeamsMeetings, eq(calendarEventTeamsMeetings.eventId, calendarEvents.id))
          .leftJoin(calendarEventMeetingHosts, onEvent)
          .where(during);
  // A meeting without a host row is on the institution account; a class whose link was replaced by hand does not use its meeting.
  const shared = classes.some((row) => row.subject === null) ? await sharedSubject(reader, account.platform) : null;
  return classes.some((row) => (row.subject ?? shared) === account.subject && row.joinUrl !== null && sameLink(row.joinUrl, row.meetingUrl));
}
