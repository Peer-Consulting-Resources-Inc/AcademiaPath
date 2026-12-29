'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { contentAbilities } from '@/components/content/contentDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useLocalizedState } from '@/components/i18n/useLocalizedState';
import { HostNotice } from '@/components/meetings/HostNotice';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { useWorkspace } from '@/components/session/WorkspaceProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { SelectField, TextField } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Calendar, CalendarDueDate, CalendarEvent, CalendarEventInput, Course, CurrentUser, GoogleMeetStatus, LivePlatform, MicrosoftTeamsStatus, SessionRecording, TeachingSessionMode } from '@/lib/api/types';
import {
  DEFAULT_TIME_ZONE,
  EventStatusBadge,
  PlainText,
  TIME_ZONES,
  addDays,
  dateInZone,
  eventDay,
  formatEventWhen,
  formatInZone,
  formatPlainDate,
  formatTimeInZone,
  instantToWall,
  todayIn,
  wallTimeToInstant,
} from './communicationDisplay';
import { isGoogleMeet, isTeamsMeeting, joinPhase, linkHost, playsInApp, startsSoon } from './joinWindow';
import { LiveClassTabs } from '@/components/layout/CourseTabs';

type Load<T> = { status: 'loading' } | { status: 'not-found' } | { status: 'error'; message: string } | { status: 'ready'; data: T };
const WINDOW_DAYS = 30;
const textareaClasses = 'mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm disabled:bg-slate-100';

function useLoader<T>(fetcher: () => Promise<T>) {
  const { handleUnauthorized } = useSession();
  const { locale } = useLocale();
  const [state, setState] = useState<Load<T>>({ status: 'loading' });
  const load = useCallback(async () => {
    try {
      setState({ status: 'ready', data: await fetcher() });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      else if (isApiError(error, 404) || isApiError(error, 400)) setState({ status: 'not-found' });
      else setState({ status: 'error', message: describeApiError(error, locale) });
    }
  }, [fetcher, handleUnauthorized, locale]);
  useEffect(() => {
    setState({ status: 'loading' });
    void load();
  }, [load]);
  return { state, load };
}

/** A 30-day window starting at local midnight of `start` in the institution's zone (sent as explicit instants). */
function useWindow() {
  const [start, setStart] = useState(() => todayIn(DEFAULT_TIME_ZONE));
  const range = useMemo(
    () => ({ from: wallTimeToInstant(start, '00:00', DEFAULT_TIME_ZONE), to: wallTimeToInstant(addDays(start, WINDOW_DAYS), '00:00', DEFAULT_TIME_ZONE) }),
    [start],
  );
  return { start, setStart, range };
}

function WindowControls({ start, setStart }: { start: string; setStart: (value: string) => void }) {
  const { t, locale } = useLocale();
  const c = t.communications.calendar;
  return (
    <div className="flex flex-wrap items-center gap-2" data-window={start}>
      <Button size="sm" variant="secondary" onClick={() => setStart(addDays(start, -WINDOW_DAYS))}>
        {c.previous}
      </Button>
      <Button size="sm" variant="secondary" onClick={() => setStart(todayIn(DEFAULT_TIME_ZONE))}>
        {c.today}
      </Button>
      <Button size="sm" variant="secondary" onClick={() => setStart(addDays(start, WINDOW_DAYS))}>
        {c.next}
      </Button>
      <span className="text-sm text-slate-600">{c.period(formatPlainDate(start, locale), formatPlainDate(addDays(start, WINDOW_DAYS - 1), locale))}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Agenda

/** "miércoles, 11 de nov." → "Miércoles, 11 de nov." (CSS capitalize would also capitalize "de"). */
const upperFirst = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);

type AgendaEntry = { kind: 'event'; day: string; at: string; event: CalendarEvent } | { kind: 'due'; day: string; at: string; due: CalendarDueDate };

function agendaEntries(events: CalendarEvent[], dueDates: CalendarDueDate[], zone: string): AgendaEntry[] {
  const entries: AgendaEntry[] = [
    ...events.map((event) => ({ kind: 'event' as const, day: eventDay(event, zone), at: event.allDay ? '' : event.startsAt, event })),
    ...dueDates.map((due) => ({ kind: 'due' as const, day: dateInZone(due.dueAt, zone), at: due.dueAt, due })),
  ];
  // All-day events first within a day, then by time.
  return entries.sort((a, b) => (a.day === b.day ? a.at.localeCompare(b.at) : a.day.localeCompare(b.day)));
}

/** Upcoming events and due dates grouped by day; times always name their zone. */
export function Agenda({
  events,
  dueDates,
  zone,
  showCourse,
  renderActions,
  staffFor,
}: {
  events: CalendarEvent[];
  dueDates: CalendarDueDate[];
  zone: string;
  showCourse: boolean;
  renderActions?: (event: CalendarEvent) => ReactNode;
  /** AP-MEET-01: whether the viewer is teaching staff of the event's course (they always see the join link). */
  staffFor?: (event: CalendarEvent) => boolean;
}) {
  const { t, locale } = useLocale();
  const c = t.communications.calendar;
  const entries = agendaEntries(events, dueDates, zone);
  if (entries.length === 0) return <p className="text-sm text-slate-600">{c.none}</p>;
  const days = [...new Set(entries.map((entry) => entry.day))];
  return (
    <ol className="space-y-5" data-agenda>
      {days.map((day) => (
        <li key={day} data-day={day}>
          <h3 className="mb-2 text-sm font-semibold text-slate-700">{upperFirst(formatPlainDate(day, locale, true))}</h3>
          <ul className="space-y-2">
            {entries
              .filter((entry) => entry.day === day)
              .map((entry) =>
                entry.kind === 'event' ? (
                  <li key={entry.event.id} className="rounded-lg border border-slate-200 p-3" data-event={entry.event.title} data-event-state={entry.event.status}>
                    <div className="flex flex-wrap items-center gap-2">
                      {showCourse ? <span className="text-xs font-medium text-slate-500">{entry.event.course?.code ?? c.institution}</span> : null}
                      {entry.event.session ? <SessionBadges session={entry.event.session} /> : null}
                      {entry.event.allDay ? <Badge tone="brand">{c.allDay}</Badge> : null}
                      {entry.event.status !== 'published' ? <EventStatusBadge status={entry.event.status} /> : null}
                    </div>
                    <p className={`mt-1 font-medium break-words text-slate-900 ${entry.event.status === 'cancelled' ? 'line-through' : ''}`}>{entry.event.title}</p>
                    <p className="text-sm text-slate-600" data-event-when>
                      {formatEventWhen(entry.event, locale, c.allDay)}
                    </p>
                    {entry.event.description ? <PlainText text={entry.event.description} className="mt-1 text-sm text-slate-700" /> : null}
                    <SessionDetails event={entry.event} staff={staffFor ? staffFor(entry.event) : false} />
                    {renderActions ? renderActions(entry.event) : null}
                  </li>
                ) : (
                  <li key={`due-${entry.due.activityId}`} className="rounded-lg border border-amber-200 bg-amber-50/40 p-3" data-due={entry.due.title}>
                    <div className="flex flex-wrap items-center gap-2">
                      {showCourse && entry.due.course ? <span className="text-xs font-medium text-slate-500">{entry.due.course.code}</span> : null}
                      <Badge tone="warning">{c.due}</Badge>
                    </div>
                    <p className="mt-1 font-medium break-words text-slate-900">
                      {entry.due.course ? (
                        <Link href={`/courses/${entry.due.course.id}/activities/${entry.due.activityId}`} className="hover:underline">
                          {c.dueLabel(entry.due.title)}
                        </Link>
                      ) : (
                        c.dueLabel(entry.due.title)
                      )}
                    </p>
                    <p className="text-sm text-slate-600">
                      {formatTimeInZone(entry.due.dueAt, zone, locale)} ({zone})
                      {entry.due.lateUntil ? ` · ${c.lateUntil(formatInZone(entry.due.lateUntil, zone, locale))}` : ''}
                    </p>
                  </li>
                ),
              )}
          </ul>
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------------------------------------------------
// AP-045 hybrid teaching sessions: course events with a session number, a delivery mode, units and links

const SESSION_MODES: TeachingSessionMode[] = ['live_online', 'asynchronous', 'presentation'];
/** AP-UX-01: how long a class or event lasts, in minutes; any other length is entered as an end date and time. */
const DURATIONS = [30, 45, 60, 90, 120];
type SessionView = NonNullable<CalendarEvent['session']>;

function SessionBadges({ session }: { session: SessionView }) {
  const { t } = useLocale();
  const s = t.communications.calendar.session;
  return (
    <>
      <span data-session-number={session.number}>
        <Badge tone="gold">{s.number(session.number)}</Badge>
      </span>
      <span data-session-mode={session.deliveryMode}>
        <Badge tone="neutral">{s.modes[session.deliveryMode]}</Badge>
      </span>
    </>
  );
}

/** The current time, refreshed every 30 seconds (so a join button appears on time without a reload). */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * AP-MEET-01: a session's recordings; the API decides which are shown. Links hosted elsewhere open in a new tab;
 * AP-MEET-08: a Teams recording opens its player page here.
 */
export function RecordingLinks({ recordings }: { recordings: SessionRecording[] }) {
  const { t } = useLocale();
  const s = t.communications.calendar.session;
  const shown = recordings.filter((recording) => recording.url.startsWith('https://') || playsInApp(recording.url));
  if (shown.length === 0) return null;
  return (
    <div data-session-recordings={shown.length}>
      <p className="font-medium text-slate-800">{s.recordingsHeading}</p>
      <ul className="mt-1 space-y-1">
        {shown.map((recording) => (
          <li key={recording.id} className="break-words" data-recording={recording.title}>
            {playsInApp(recording.url) ? (
              <Link href={recording.url} className="text-brand-700 underline-offset-2 hover:underline">
                {recording.title}
              </Link>
            ) : (
              <>
                <a href={recording.url} target="_blank" rel="noopener noreferrer" className="text-brand-700 underline-offset-2 hover:underline">
                  {recording.title}
                  <span className="sr-only"> {s.newTab}</span>
                </a>{' '}
                <span className="text-slate-500" data-recording-host>
                  ({recording.host || linkHost(recording.url)})
                </span>
              </>
            )}{' '}
            {/* AP-REBUILD-01: only staff receive a recording that waits to be published. */}
            {recording.visibleToStudents ? null : <Badge tone="warning">{s.recordingHidden}</Badge>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Units (links to the course outline), the linked activity, the recordings and the external classroom link of a
 * session. AP-MEET-01: the join button reads "Join Google Meet" for meet.google.com links. Students get it from 15
 * minutes before the start until the end (all-day sessions: on their dates); staff always see the link.
 */
function SessionDetails({ event, staff }: { event: CalendarEvent; staff: boolean }) {
  const { t } = useLocale();
  const s = t.communications.calendar.session;
  const now = useNow();
  const session = event.session;
  if (!session) return null;
  const courseId = event.course?.id;
  const joinUrl = session.joinUrl && session.joinUrl.startsWith('https://') && event.status !== 'cancelled' ? session.joinUrl : null;
  return (
    <div className="mt-2 space-y-2 text-sm" data-session-details={session.number}>
      {session.units.length > 0 ? (
        <p className="break-words text-slate-700" data-session-units>
          <span className="font-medium text-slate-800">{s.units}:</span>{' '}
          {session.units.map((unit, index) => (
            <span key={unit.id}>
              {index > 0 ? ', ' : ''}
              {courseId ? (
                <Link href={`/courses/${courseId}#section-${unit.id}`} className="text-brand-700 hover:underline">
                  {unit.title}
                </Link>
              ) : (
                unit.title
              )}
            </span>
          ))}
        </p>
      ) : null}
      {session.activity && courseId ? (
        <p className="break-words text-slate-700" data-session-activity>
          <span className="font-medium text-slate-800">{s.activity}:</span>{' '}
          <Link href={`/courses/${courseId}/activities/${session.activity.id}`} className="text-brand-700 hover:underline">
            {session.activity.title}
          </Link>
        </p>
      ) : null}
      <RecordingLinks recordings={session.recordings} />
      <JoinLink event={event} joinUrl={joinUrl} staff={staff} now={now} />
      {/* AP-REBUILD-01: the API gives the organizer's address to staff only. */}
      {staff && joinUrl && session.hostEmail ? (
        <p className="text-xs break-words text-slate-600" data-teams-host>
          {s.teamsHost(session.hostEmail)}
        </p>
      ) : null}
    </div>
  );
}

function JoinLink({ event, joinUrl, staff, now }: { event: CalendarEvent; joinUrl: string | null; staff: boolean; now: Date }) {
  const { t } = useLocale();
  const s = t.communications.calendar.session;
  if (!joinUrl) return null;
  const phase = joinPhase(event, now);
  const meet = isGoogleMeet(joinUrl);
  const teams = !meet && isTeamsMeeting(joinUrl);
  const link = (prominent: boolean) => (
    <a
      href={joinUrl}
      target="_blank"
      rel="noopener noreferrer"
      className={buttonClasses({ size: prominent ? 'md' : 'sm', variant: prominent ? 'primary' : 'secondary' })}
      data-join-class
      data-join-meet={meet ? 'true' : 'false'}
    >
      {meet ? s.joinMeet : teams ? s.joinTeams : s.join}
      <span className="sr-only"> {s.external}</span>
    </a>
  );
  if (phase === 'open') {
    const soon = startsSoon(event, now);
    return (
      <div className="flex flex-wrap items-center gap-2" data-join-state="open" data-join-live={soon ? 'soon' : 'live'}>
        {link(true)}
        <Badge tone="success">{soon ? s.joinSoon : s.joinOpen}</Badge>
      </div>
    );
  }
  if (staff) return <div data-join-state={phase}>{link(false)}</div>;
  if (phase === 'before') {
    return (
      <p className="text-slate-600" data-join-state="before">
        {event.allDay ? s.joinLaterAllDay : s.joinLater}
      </p>
    );
  }
  return null;
}

const PLAN_PAST_DAYS = 180;
const PLAN_FUTURE_DAYS = 219;

/** The course's teaching sessions in number order, with their units (one calendar request over a wide window). */
function SessionPlan({ courseId, version, staff, onLastNumber }: { courseId: string; version: number; staff: boolean; onLastNumber: (number: number) => void }) {
  const { t, locale } = useLocale();
  const c = t.communications.calendar;
  const s = c.session;
  const range = useMemo(() => {
    const today = todayIn(DEFAULT_TIME_ZONE);
    return { from: wallTimeToInstant(addDays(today, -PLAN_PAST_DAYS), '00:00', DEFAULT_TIME_ZONE), to: wallTimeToInstant(addDays(today, PLAN_FUTURE_DAYS), '00:00', DEFAULT_TIME_ZONE) };
  }, []);
  const fetcher = useCallback(() => {
    void version;
    return api.courseCalendar(courseId, range);
  }, [courseId, range, version]);
  const { state } = useLoader<Calendar>(fetcher);
  const sessions =
    state.status === 'ready'
      ? state.data.events.filter((event) => event.session).sort((a, b) => a.session!.number - b.session!.number || a.startsAt.localeCompare(b.startsAt))
      : [];
  const ready = state.status === 'ready';
  const last = sessions.at(-1)?.session?.number ?? 0;
  useEffect(() => {
    if (ready) onLastNumber(last);
  }, [ready, last, onLastNumber]);
  return (
    <Card as="section" aria-labelledby="session-plan-heading" className="space-y-3" data-session-plan={sessions.length}>
      <h2 id="session-plan-heading" className="font-semibold text-brand-600">
        {s.planHeading}
      </h2>
      <p className="text-sm text-slate-600">{staff ? s.planIntro : s.planIntroStudent}</p>
      {state.status === 'loading' ? (
        <p className="text-sm text-slate-600">{s.planLoading}</p>
      ) : state.status !== 'ready' ? (
        <Alert tone="error">{state.status === 'error' ? state.message : t.common.loadError}</Alert>
      ) : sessions.length === 0 ? (
        <p className="text-sm text-slate-600" data-session-plan-empty>
          {s.planNone}
        </p>
      ) : (
        <ol className="divide-y divide-slate-100">
          {sessions.map((event) => (
            <li key={event.id} className="grid gap-1 py-3 sm:grid-cols-[minmax(0,16rem)_minmax(0,1fr)] sm:gap-4" data-plan-session={event.session!.number}>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <SessionBadges session={event.session!} />
                  {event.status !== 'published' ? <EventStatusBadge status={event.status} /> : null}
                </div>
                <p className="mt-1 text-sm text-slate-600">{formatEventWhen(event, locale, c.allDay)}</p>
              </div>
              <div className="min-w-0">
                <p className={`font-medium break-words text-slate-900 ${event.status === 'cancelled' ? 'line-through' : ''}`}>{event.title}</p>
                <p className="text-sm break-words text-slate-600" data-plan-units>
                  {event.session!.units.length ? event.session!.units.map((unit) => unit.title).join(', ') : s.noUnits}
                </p>
              </div>
            </li>
          ))}
        </ol>
      )}
      <p className="text-xs text-slate-500">{s.planRange}</p>
    </Card>
  );
}

type SessionOptions = { status: 'idle' | 'loading' | 'error' } | { status: 'ready'; units: Array<{ id: string; title: string }>; activities: Array<{ id: string; label: string }> };

/** The course's units and activities for the session form, loaded only when a session is being configured. */
/** AP-MEET-02: whether Google Meets can be created (null while loading, on failure, or for institution events). */
function useMeetAvailability(enabled: boolean): GoogleMeetStatus | null {
  const [status, setStatus] = useState<GoogleMeetStatus | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    api
      .googleMeetAvailability()
      .then((value) => active && setStatus(value.status))
      .catch(() => active && setStatus(null));
    return () => {
      active = false;
    };
  }, [enabled]);
  return enabled ? status : null;
}

/** AP-MEET-03: the live-class platform new sessions use (null while loading or on failure). */
function useLivePlatform(enabled: boolean): LivePlatform | null {
  const [platform, setPlatform] = useState<LivePlatform | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    api
      .liveClassPlatform()
      .then((value) => active && setPlatform(value.platform))
      .catch(() => active && setPlatform(null));
    return () => {
      active = false;
    };
  }, [enabled]);
  return enabled ? platform : null;
}

/** AP-MEET-03: whether Teams meetings can be created (null while loading, on failure, or when not needed). */
function useTeamsAvailability(enabled: boolean): MicrosoftTeamsStatus | null {
  const [status, setStatus] = useState<MicrosoftTeamsStatus | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    api
      .microsoftTeamsAvailability()
      .then((value) => active && setStatus(value.status))
      .catch(() => active && setStatus(null));
    return () => {
      active = false;
    };
  }, [enabled]);
  return enabled ? status : null;
}

function useSessionOptions(courseId: string | null, enabled: boolean): SessionOptions {
  const [options, setOptions] = useState<SessionOptions>({ status: 'idle' });
  useEffect(() => {
    if (!courseId || !enabled || options.status !== 'idle') return;
    setOptions({ status: 'loading' });
    void (async () => {
      try {
        const units = (await api.listSections(courseId, { limit: 100 })).items.map((section) => ({ id: section.id, title: section.title }));
        const pages = await Promise.all(units.map((unit) => api.listActivities(courseId, unit.id, { limit: 100 })));
        const activities = pages.flatMap((page, index) => page.items.map((activity) => ({ id: activity.id, label: `${units[index]!.title} · ${activity.title}` })));
        setOptions({ status: 'ready', units, activities });
      } catch {
        setOptions({ status: 'error' });
      }
    })();
  }, [courseId, enabled, options.status]);
  return options;
}

// ---------------------------------------------------------------------------------------------------------
// /calendar

export function MyCalendarView() {
  return <RequireAuth>{() => <MyCalendar />}</RequireAuth>;
}

function MyCalendar() {
  const { t } = useLocale();
  const c = t.communications.calendar;
  const workspace = useWorkspace();
  const { start, setStart, range } = useWindow();
  const [courseId, setCourseId] = useState('');
  const fetcher = useCallback(() => api.myCalendar({ ...range, courseId: courseId || null }), [range, courseId]);
  const { state } = useLoader<Calendar>(fetcher);
  // Only courses the user holds a role in (administrator access alone gives no personal calendar).
  const mine = workspace.courses.filter((course) => workspace.roleByCourse.get(course.id));
  return (
    <div className="space-y-6">
      <PageHeader title={c.title} description={c.intro} />
      <Card className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <SelectField
            id="calendar-course"
            label={c.course}
            value={courseId}
            onChange={(event) => setCourseId(event.target.value)}
            options={[{ value: '', label: c.allCourses }, ...mine.map((course) => ({ value: course.id, label: `${course.code} · ${course.title}` }))]}
          />
          <WindowControls start={start} setStart={setStart} />
        </div>
        {state.status === 'loading' ? (
          <p role="status" className="text-sm text-slate-600">
            {c.loading}
          </p>
        ) : state.status === 'not-found' ? (
          <Alert tone="info">{c.none}</Alert>
        ) : state.status === 'error' ? (
          <Alert tone="error">{state.message}</Alert>
        ) : (
          <>
            <p className="text-xs text-slate-500">{c.timeZoneNote(state.data.timeZone)}</p>
            <Agenda
              events={state.data.events}
              dueDates={state.data.dueDates}
              zone={state.data.timeZone}
              showCourse={!courseId}
              staffFor={(event) => {
                const role = event.course ? workspace.roleByCourse.get(event.course.id) : null;
                return role === 'instructor' || role === 'non_editing_instructor';
              }}
            />
          </>
        )}
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------
// /courses/[id]/calendar

export function CourseCalendarView({ courseId }: { courseId: string }) {
  return <RequireAuth>{(user) => <CourseCalendar courseId={courseId} user={user} />}</RequireAuth>;
}

function CourseCalendar({ courseId, user }: { courseId: string; user: CurrentUser }) {
  const { t } = useLocale();
  const c = t.communications.calendar;
  const fetchCourse = useCallback(() => api.getCourse(courseId), [courseId]);
  const { state } = useLoader<Course>(fetchCourse);
  if (state.status === 'loading') {
    return (
      <p role="status" className="text-sm text-slate-600">
        {c.loading}
      </p>
    );
  }
  if (state.status === 'not-found') return <EmptyState titleAs="h1" title={t.assignments.book.notAvailableTitle} description={t.assignments.book.notAvailableDescription} />;
  if (state.status === 'error') return <Alert tone="error">{state.message}</Alert>;
  const course = state.data;
  const abilities = contentAbilities(user, course.viewerRole);
  return (
    <div className="space-y-6">
      <PageHeader
        title={c.courseTitle}
        kicker={course.code}
        breadcrumbLabel={t.common.breadcrumb}
        breadcrumbs={[{ label: t.nav.myCourses, href: '/courses' }, { label: course.title, href: `/courses/${courseId}` }, { label: c.title }]}
      />
      <LiveClassTabs courseId={courseId} />
      <EventCalendar target={{ kind: 'course', courseId }} staff={abilities.viewAllCommunications} canManage={abilities.manageCommunications} />
    </div>
  );
}

export type EventTarget = { kind: 'course'; courseId: string } | { kind: 'institution' };

/** One calendar (a course's, or the institution-wide events) with staff management when allowed. */
export function EventCalendar({ target, staff, canManage }: { target: EventTarget; staff: boolean; canManage: boolean }) {
  const { t } = useLocale();
  const c = t.communications.calendar;
  const { start, setStart, range } = useWindow();
  const courseId = target.kind === 'course' ? target.courseId : null;
  const fetcher = useCallback(
    async (): Promise<Calendar> =>
      courseId
        ? api.courseCalendar(courseId, range)
        : { timeZone: DEFAULT_TIME_ZONE, ...range, events: (await api.institutionEvents(range)).items, dueDates: [] },
    [courseId, range],
  );
  const { state, load } = useLoader<Calendar>(fetcher);
  const [version, setVersion] = useState(0);
  // The course's highest class number, so the form can suggest the next one (null until the plan is loaded).
  const [lastNumber, setLastNumber] = useState<number | null>(null);
  const reload = () => {
    void load();
    setVersion((value) => value + 1);
  };
  const prefix = courseId ? 'course' : 'institution';
  return (
    <div className="space-y-6">
      {canManage ? (
        <EventForm
          prefix={prefix}
          target={target}
          defaultZone={state.status === 'ready' ? state.data.timeZone : undefined}
          nextNumber={lastNumber === null ? undefined : Math.min(lastNumber + 1, 999)}
          onSaved={reload}
        />
      ) : staff ? <Alert tone="info">{c.manage.readOnly}</Alert> : null}
      <Card as="section" aria-labelledby={`${prefix}-calendar-heading`} className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 id={`${prefix}-calendar-heading`} className="font-semibold text-brand-600">
            {courseId ? c.courseTitle : c.institutionTitle}
          </h2>
          <WindowControls start={start} setStart={setStart} />
        </div>
        {state.status === 'loading' ? (
          <p className="text-sm text-slate-600">{c.loading}</p>
        ) : state.status !== 'ready' ? (
          <Alert tone="error">{state.status === 'error' ? state.message : t.common.loadError}</Alert>
        ) : (
          <>
            <p className="text-xs text-slate-500">{c.timeZoneNote(state.data.timeZone)}</p>
            <Agenda
              events={state.data.events}
              dueDates={state.data.dueDates}
              zone={state.data.timeZone}
              showCourse={false}
              staffFor={() => staff}
              renderActions={
                canManage
                  ? (event) => (
                      <>
                        <EventActions prefix={prefix} target={target} event={event} onChanged={reload} />
                        {event.session ? <RecordingsManager event={event} onChanged={reload} /> : null}
                      </>
                    )
                  : undefined
              }
            />
          </>
        )}
      </Card>
      {courseId ? <SessionPlan courseId={courseId} version={version} staff={staff} onLastNumber={setLastNumber} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Staff: create, edit, publish or hide, cancel, delete

const inputOf = (event: CalendarEvent, status: 'hidden' | 'published'): CalendarEventInput =>
  event.allDay && event.startDate && event.endDate
    ? { title: event.title, description: event.description, allDay: true, startDate: event.startDate, endDate: event.endDate, timeZone: event.timeZone, status }
    : { title: event.title, description: event.description, allDay: false, startsAt: event.startsAt, endsAt: event.endsAt, timeZone: event.timeZone, status };

type EventMode = 'idle' | 'edit' | 'cancel' | 'delete';

function EventActions({ prefix, target, event, onChanged }: { prefix: string; target: EventTarget; event: CalendarEvent; onChanged: () => void }) {
  const { t } = useLocale();
  const m = t.communications.calendar.manage;
  const { run, pending, result, clearResult } = useCsrfAction();
  const [mode, setMode] = useState<EventMode>('idle');
  const open = (next: EventMode) => {
    clearResult();
    setMode(next);
  };
  const act = async <T,>(action: (csrf: string) => Promise<T>, message: string) => {
    const done = await run(action, () => message);
    if (done !== null) {
      setMode('idle');
      onChanged();
    }
  };
  if (event.status === 'cancelled') return null;
  return (
    <div className="mt-2 space-y-2" data-event-actions={event.title}>
      {mode === 'edit' ? <EventForm prefix={`${prefix}-edit-${event.id}`} target={target} event={event} onSaved={(keepOpen) => {
            // AP-MEET-02: saved, but the Google Meet failed: the form stays open with the explanation.
            if (!keepOpen) setMode('idle');
            onChanged();
          }} onClose={() => setMode('idle')} /> : null}
      {mode === 'cancel' || mode === 'delete' ? (
        <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <p className="text-sm text-amber-900">{mode === 'cancel' ? m.cancelConfirm : m.deleteConfirm}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={pending}
              onClick={() =>
                void (mode === 'cancel' ? act((csrf) => api.cancelEvent(event.id, csrf), m.cancelledDone) : act((csrf) => api.deleteEvent(event.id, csrf), m.deleted))
              }
            >
              {mode === 'cancel' ? m.cancelEvent : m.delete}
            </Button>
            <Button size="sm" variant="secondary" disabled={pending} onClick={() => setMode('idle')}>
              {m.keep}
            </Button>
          </div>
        </div>
      ) : null}
      {mode === 'idle' ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={pending} onClick={() => open('edit')}>
            {m.edit}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={pending}
            onClick={() => void act((csrf) => api.updateEvent(event.id, inputOf(event, event.status === 'published' ? 'hidden' : 'published'), csrf), m.saved)}
          >
            {event.status === 'published' ? m.hide : m.publish}
          </Button>
          {event.publishedAt ? (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => open('cancel')}>
              {m.cancelEvent}
            </Button>
          ) : (
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => open('delete')}>
              {m.delete}
            </Button>
          )}
        </div>
      ) : null}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------
// AP-MEET-01 staff: a session's class recordings (instructors and administrators; the API checks every change)

const MAX_RECORDINGS = 10;
type RecordingMode = { kind: 'idle' } | { kind: 'edit'; id: string } | { kind: 'remove'; id: string };

function RecordingsManager({ event, onChanged }: { event: CalendarEvent; onChanged: () => void }) {
  const { t } = useLocale();
  const s = t.communications.calendar.session;
  const { run, pending, result, clearResult } = useCsrfAction();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<RecordingMode>({ kind: 'idle' });
  const recordings = event.session?.recordings ?? [];
  const panelId = `recordings-${event.id}`;
  const act = async <T,>(action: (csrf: string) => Promise<T>, message: string): Promise<boolean> => {
    const done = await run(action, () => message);
    if (done === null) return false;
    setMode({ kind: 'idle' });
    onChanged();
    return true;
  };
  const choose = (next: RecordingMode) => {
    clearResult();
    setMode(next);
  };
  const move = (index: number, delta: -1 | 1) => {
    const ids = recordings.map((recording) => recording.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + delta, 0, moved!);
    void act((csrf) => api.reorderRecordings(event.id, ids, csrf), s.recordingsReordered);
  };
  return (
    <div className="mt-2" data-recordings-manager={event.title}>
      <Button
        size="sm"
        variant="secondary"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          clearResult();
          setMode({ kind: 'idle' });
          setOpen(!open);
        }}
      >
        {open ? s.closeRecordings : s.manageRecordings(recordings.length)}
      </Button>
      {open ? (
        <div id={panelId} className="mt-2 space-y-3 rounded-lg border border-slate-200 p-3">
          {recordings.length > 0 ? (
            <ol className="space-y-2">
              {recordings.map((recording, index) => (
                <li key={recording.id} className="space-y-2" data-manage-recording={recording.title}>
                  {mode.kind === 'edit' && mode.id === recording.id ? (
                    <RecordingForm
                      idPrefix={`${panelId}-edit-${recording.id}`}
                      initial={recording}
                      submitLabel={s.save}
                      pending={pending}
                      onSubmit={(body) => act((csrf) => api.updateRecording(event.id, recording.id, body, csrf), s.recordingSaved)}
                      onClose={() => choose({ kind: 'idle' })}
                    />
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="min-w-0 text-sm break-words text-slate-800">
                        {recording.title} <span className="text-slate-500">({recording.host})</span>
                        {recording.visibleToStudents ? null : (
                          <span className="ml-2">
                            <Badge tone="warning">{s.recordingHidden}</Badge>
                          </span>
                        )}
                      </span>
                      <div className="flex flex-wrap gap-1">
                        <Button
                          size="sm"
                          variant={recording.visibleToStudents ? 'ghost' : 'primary'}
                          aria-label={recording.visibleToStudents ? s.hideRecording(recording.title) : s.publishRecording(recording.title)}
                          disabled={pending}
                          onClick={() =>
                            void act(
                              (csrf) => api.setRecordingVisibility(event.id, recording.id, !recording.visibleToStudents, csrf),
                              recording.visibleToStudents ? s.recordingHiddenDone : s.recordingPublishedDone,
                            )
                          }
                        >
                          {recording.visibleToStudents ? s.hide : s.publish}
                        </Button>
                        <Button size="sm" variant="ghost" aria-label={s.moveUp(recording.title)} disabled={pending || index === 0} onClick={() => move(index, -1)}>
                          {s.up}
                        </Button>
                        <Button size="sm" variant="ghost" aria-label={s.moveDown(recording.title)} disabled={pending || index === recordings.length - 1} onClick={() => move(index, 1)}>
                          {s.down}
                        </Button>
                        <Button size="sm" variant="secondary" aria-label={s.editRecording(recording.title)} disabled={pending} onClick={() => choose({ kind: 'edit', id: recording.id })}>
                          {s.edit}
                        </Button>
                        <Button size="sm" variant="ghost" aria-label={s.removeRecording(recording.title)} disabled={pending} onClick={() => choose({ kind: 'remove', id: recording.id })}>
                          {s.remove}
                        </Button>
                      </div>
                    </div>
                  )}
                  {mode.kind === 'remove' && mode.id === recording.id ? (
                    <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
                      <p className="text-sm text-amber-900">{s.removeConfirm(recording.title)}</p>
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" disabled={pending} onClick={() => void act((csrf) => api.removeRecording(event.id, recording.id, csrf), s.recordingRemoved)}>
                          {s.remove}
                        </Button>
                        <Button size="sm" variant="secondary" disabled={pending} onClick={() => choose({ kind: 'idle' })}>
                          {s.keep}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : null}
          {event.session?.linkOnly && event.status !== 'cancelled' ? (
            <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600" data-link-only>
              {t.meetingAccount.form.linkOnly}
            </p>
          ) : (event.session?.googleMeet || event.session?.teamsMeeting) && event.status !== 'cancelled' ? (
            <div className="space-y-2 rounded-lg bg-slate-50 p-3" {...(event.session?.teamsMeeting ? { 'data-teams-recordings': '' } : { 'data-meet-recordings': '' })}>
              <p className="text-xs text-slate-600">{event.session?.teamsMeeting ? s.teamsRecordingsHelp : s.meetRecordingsHelp}</p>
              <Button
                size="sm"
                variant="secondary"
                disabled={pending}
                onClick={() =>
                  void run(
                    (csrf) => api.checkSessionRecordings(event.id, csrf),
                    (value) =>
                      value.result === 'checked'
                        ? event.session?.teamsMeeting && value.imported === 0
                          ? s.teamsCheckedNone
                          : s.checkResult.checked(value.imported)
                        : s.checkResult[value.result],
                  ).then((value) => {
                    if (value && value.imported > 0) onChanged();
                  })
                }
              >
                {pending ? s.checkingRecordings : s.checkRecordings}
              </Button>
            </div>
          ) : null}
          {event.status === 'cancelled' ? (
            <p className="text-sm text-slate-600">{s.recordingCancelled}</p>
          ) : recordings.length >= MAX_RECORDINGS ? (
            <p className="text-sm text-slate-600">{s.recordingLimit}</p>
          ) : (
            <RecordingForm
              idPrefix={`${panelId}-new`}
              submitLabel={s.addRecording}
              pending={pending}
              resetOnSuccess
              onSubmit={(body) => act((csrf) => api.addRecording(event.id, body, csrf), s.recordingAdded)}
            />
          )}
          {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Title and https:// link of one recording; the API checks both again. */
function RecordingForm({
  idPrefix,
  initial,
  submitLabel,
  pending,
  resetOnSuccess,
  onSubmit,
  onClose,
}: {
  idPrefix: string;
  initial?: SessionRecording;
  submitLabel: string;
  pending: boolean;
  resetOnSuccess?: boolean;
  onSubmit: (body: { title: string; url: string }) => Promise<boolean>;
  onClose?: () => void;
}) {
  const { t } = useLocale();
  const s = t.communications.calendar.session;
  const [title, setTitle] = useState(initial?.title ?? '');
  const [url, setUrl] = useState(initial?.url ?? '');
  // Which fields are invalid (the messages follow the interface language).
  const [invalid, setInvalid] = useState<{ title: boolean; url: boolean }>({ title: false, url: false });
  const submit = async (formEvent: FormEvent<HTMLFormElement>) => {
    formEvent.preventDefault();
    const body = { title: title.trim(), url: url.trim() };
    // AP-MEET-03: a Teams recording's own address may be kept as it is (it keeps playing here).
    const keptInApp = Boolean(initial && playsInApp(initial.url) && body.url === initial.url);
    const next = { title: body.title.length === 0 || body.title.length > 200, url: !keptInApp && (!/^https:\/\/\S+$/i.test(body.url) || body.url.length > 2000) };
    setInvalid(next);
    if (next.title || next.url) return;
    if ((await onSubmit(body)) && resetOnSuccess) {
      setTitle('');
      setUrl('');
    }
  };
  return (
    <form onSubmit={(formEvent) => void submit(formEvent)} noValidate className="space-y-2" data-recording-form>
      <TextField id={`${idPrefix}-title`} label={s.recordingTitle} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} error={invalid.title ? s.recordingTitleInvalid : undefined} />
      <TextField
        id={`${idPrefix}-url`}
        label={s.recordingUrl}
        hint={s.recordingUrlHint}
        type="url"
        inputMode="url"
        value={url}
        maxLength={2000}
        onChange={(e) => setUrl(e.target.value)}
        error={invalid.url ? s.recordingUrlInvalid : undefined}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {submitLabel}
        </Button>
        {onClose ? (
          <Button size="sm" variant="secondary" disabled={pending} onClick={onClose}>
            {s.close}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/**
 * Create (no `event`) or edit an event. Times are wall-clock values in the chosen zone, sent with explicit offsets.
 * AP-UX-01: a new course event is a live online class unless another type is chosen; the end follows from the start and
 * the duration; the number, the time zone and the automatic meeting come filled in.
 */
function EventForm({
  prefix,
  target,
  event,
  defaultZone = DEFAULT_TIME_ZONE,
  nextNumber,
  onSaved,
  onClose,
}: {
  prefix: string;
  target: EventTarget;
  event?: CalendarEvent;
  defaultZone?: string;
  nextNumber?: number;
  onSaved: (keepOpen?: boolean) => void;
  onClose?: () => void;
}) {
  const { t, locale } = useLocale();
  const m = t.communications.calendar.manage;
  const { run, pending, result } = useCsrfAction();
  // The course's time zone until another one is chosen.
  const [chosenZone, setChosenZone] = useState<string | null>(event?.timeZone ?? null);
  const zone = chosenZone ?? defaultZone;
  const startWall = event && !event.allDay ? instantToWall(event.startsAt, event.timeZone) : null;
  const endWall = event && !event.allDay ? instantToWall(event.endsAt, event.timeZone) : null;
  const defaultDate = addDays(todayIn(DEFAULT_TIME_ZONE), 1);
  const [title, setTitle] = useState(event?.title ?? '');
  const [description, setDescription] = useState(event?.description ?? '');
  const [allDay, setAllDay] = useState(event?.allDay ?? false);
  const [startDate, setStartDate] = useState(event?.startDate ?? startWall?.date ?? defaultDate);
  const [startTime, setStartTime] = useState(startWall?.time ?? '19:00');
  const lasts = event && !event.allDay ? (Date.parse(event.endsAt) - Date.parse(event.startsAt)) / 60_000 : 60;
  const [duration, setDuration] = useState<number | 'custom'>(DURATIONS.includes(lasts) ? lasts : 'custom');
  // Used for all-day events and for a custom end.
  const [endDate, setEndDate] = useState(event?.endDate ?? endWall?.date ?? defaultDate);
  const [endTime, setEndTime] = useState(endWall?.time ?? '20:00');
  const [status, setStatus] = useState<'hidden' | 'published'>(event?.status === 'published' ? 'published' : 'hidden');
  const [error, setError] = useLocalizedState<string | null>(null);
  const zones = TIME_ZONES.includes(zone) ? TIME_ZONES : [zone, ...TIME_ZONES];
  const customEnd = !allDay && duration === 'custom';
  /** When it ends, or null while a date or time is missing. */
  const endsAtFor = (): string | null => {
    if (!startDate || !startTime) return null;
    if (duration === 'custom') return endDate && endTime ? wallTimeToInstant(endDate, endTime, zone) : null;
    return new Date(Date.parse(wallTimeToInstant(startDate, startTime, zone)) + duration * 60_000).toISOString();
  };
  const chooseDuration = (value: string) => {
    if (value !== 'custom') return setDuration(Number(value));
    // Start from the end the chosen duration gave.
    const end = endsAtFor();
    if (end) {
      const wall = instantToWall(end, zone);
      setEndDate(wall.date);
      setEndTime(wall.time);
    }
    setDuration('custom');
  };
  // AP-045: teaching session details (course events only).
  const sf = t.communications.calendar.session.form;
  const sessionModes = t.communications.calendar.session.modes;
  const courseId = target.kind === 'course' ? target.courseId : null;
  const [kind, setKind] = useState<TeachingSessionMode | 'event'>(event ? (event.session?.deliveryMode ?? 'event') : courseId ? 'live_online' : 'event');
  const isSession = kind !== 'event';
  const mode: TeachingSessionMode = kind === 'event' ? 'live_online' : kind;
  // The next class number until another one is entered.
  const [enteredNumber, setSessionNumber] = useState<string | null>(event?.session ? String(event.session.number) : null);
  const sessionNumber = enteredNumber ?? (nextNumber ? String(nextNumber) : '');
  const [joinUrl, setJoinUrl] = useState(event?.session?.joinUrl ?? '');
  const [unitIds, setUnitIds] = useState<string[]>(event?.session?.units.map((unit) => unit.id) ?? []);
  const [activityId, setActivityId] = useState(event?.session?.activity?.id ?? '');
  const options = useSessionOptions(courseId, isSession);
  // AP-MEET-02, AP-MEET-03: the platform's meeting is created with the class unless this is unticked; a class that
  // already has a link typed by hand keeps it unless this is ticked.
  const [autoMeeting, setAutoMeeting] = useState(!event?.session?.joinUrl);
  const meetStatus = useMeetAvailability(Boolean(courseId));
  const [meetError, setMeetError] = useState<{ failure: unknown; teams: boolean } | null>(null);
  // AP-MEET-03: the class's platform (the one it was created with, else the administrator's setting).
  const setting = useLivePlatform(Boolean(courseId));
  const platform: LivePlatform = event?.session?.platform ?? (event?.session?.googleMeet ? 'google_meet' : null) ?? setting ?? 'google_meet';
  const meetOffered = Boolean(courseId) && isSession && mode === 'live_online' && platform === 'google_meet' && !event?.session?.googleMeet && meetStatus !== null;
  const useMeet = meetOffered && autoMeeting && meetStatus === 'connected';
  const teamsStatus = useTeamsAvailability(Boolean(courseId) && platform === 'microsoft_teams');
  const teamsOffered = Boolean(courseId) && isSession && mode === 'live_online' && platform === 'microsoft_teams' && !event?.session?.teamsMeeting && teamsStatus !== null;
  const useTeams = teamsOffered && autoMeeting && teamsStatus === 'connected';
  // AP-MEET-04: the account that hosts the class, and whether it already hosts another one at that time.
  const linkOnly = Boolean(event?.session?.linkOnly);
  const hasMeeting = isSession && mode === 'live_online' && !linkOnly && Boolean(event?.session?.googleMeet || event?.session?.teamsMeeting);
  const hosting = (useMeet || useTeams || hasMeeting) && event?.status !== 'cancelled' && !allDay && Boolean(endsAtFor()) && Boolean(event || title.trim());
  const hostedFrom = hosting ? wallTimeToInstant(startDate, startTime, zone) : '';
  const hostedUntil = (hosting && endsAtFor()) || '';
  const joinLabel = platform === 'zoom' ? sf.joinUrlZoom : platform === 'other' ? sf.joinUrlOther : sf.joinUrl;
  const joinHint = platform === 'zoom' || platform === 'other' ? sf.joinUrlPlatformHint : sf.joinUrlHint;
  const sessionField = (): CalendarEventInput['session'] | 'invalid-number' | 'invalid-url' | undefined => {
    if (!courseId) return undefined;
    if (!isSession) return event?.session ? null : undefined;
    const number = Number(sessionNumber.trim());
    if (!/^\d+$/.test(sessionNumber.trim()) || number < 1 || number > 999) return 'invalid-number';
    const link = mode === 'asynchronous' || useMeet || useTeams ? '' : joinUrl.trim();
    if (link) {
      try {
        if (new URL(link).protocol !== 'https:') return 'invalid-url';
      } catch {
        return 'invalid-url';
      }
    }
    return { number, deliveryMode: mode, joinUrl: link || null, unitIds, activityId: activityId || null };
  };

  const submit = async () => {
    if (!title.trim()) return setError((m) => m.communications.calendar.manage.titleRequired);
    const endsAt = allDay ? null : endsAtFor();
    if (allDay ? !startDate || !endDate : !endsAt) return setError((m) => m.communications.calendar.manage.datesRequired);
    const session = sessionField();
    if (session === 'invalid-number') return setError((m) => m.communications.calendar.session.form.numberRange);
    if (session === 'invalid-url') return setError((m) => m.communications.calendar.session.form.joinUrlInvalid);
    let body: CalendarEventInput;
    if (!endsAt) {
      if (endDate < startDate) return setError((m) => m.communications.calendar.manage.endBeforeStart);
      body = { title: title.trim(), description: description.trim() || null, allDay: true, startDate, endDate, timeZone: zone, status };
    } else {
      const startsAt = wallTimeToInstant(startDate, startTime, zone);
      if (Date.parse(endsAt) <= Date.parse(startsAt)) return setError((m) => m.communications.calendar.manage.endBeforeStart);
      body = { title: title.trim(), description: description.trim() || null, allDay: false, startsAt, endsAt, timeZone: zone, status };
    }
    if (session !== undefined) body = { ...body, session };
    setError(null);
    setMeetError(null);
    const withMeet = useMeet;
    const withTeams = useTeams;
    // The session is saved first; the Google Meet (or Teams meeting) is created afterwards, so a failure never loses it.
    const saved = await run(
      async (csrf) => {
        const savedEvent = await (event
          ? api.updateEvent(event.id, body, csrf)
          : target.kind === 'course'
            ? api.createCourseEvent(target.courseId, body, csrf)
            : api.createInstitutionEvent(body, csrf));
        if (!withMeet && !withTeams) return { failure: null as unknown };
        try {
          await (withTeams ? api.createSessionTeams(savedEvent.id, csrf) : api.createSessionMeet(savedEvent.id, csrf));
          return { failure: null as unknown };
        } catch (failure) {
          return { failure };
        }
      },
      (value) => `${event ? m.saved : m.created}${(withMeet || withTeams) && !value.failure ? ` ${withTeams ? sf.teamsCreated : sf.meetCreated}` : ''}`,
    );
    if (saved?.failure) setMeetError({ failure: saved.failure, teams: withTeams });
    if (saved && !event) {
      setTitle('');
      setDescription('');
      // Ready for the next session: the following number, same mode and link, no units or activity.
      if (session) {
        setSessionNumber(String(Math.min(session.number + 1, 999)));
        setUnitIds([]);
        setActivityId('');
      }
    }
    if (saved) onSaved(Boolean(event && saved.failure));
  };

  const form = (
    <form
      className="space-y-3"
      data-event-form={event ? 'edit' : 'create'}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <TextField id={`${prefix}-event-title`} label={m.title} maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
      {courseId ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            id={`${prefix}-event-kind`}
            label={sf.kind}
            value={kind}
            onChange={(e) => setKind(e.target.value as TeachingSessionMode | 'event')}
            options={[...SESSION_MODES.map((value) => ({ value, label: sessionModes[value] })), { value: 'event', label: sf.otherEvent }]}
          />
          {isSession ? <TextField id={`${prefix}-session-number`} inputMode="numeric" label={sf.number} maxLength={3} value={sessionNumber} suggested={!event} onChange={(e) => setSessionNumber(e.target.value)} /> : null}
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField id={`${prefix}-event-start-date`} type="date" label={m.startDate} value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        {!allDay ? <TextField id={`${prefix}-event-start-time`} type="time" label={m.startTime} value={startTime} onChange={(e) => setStartTime(e.target.value)} /> : null}
        {!allDay ? (
          <SelectField
            id={`${prefix}-event-duration`}
            label={m.duration}
            value={String(duration)}
            onChange={(e) => chooseDuration(e.target.value)}
            options={[...DURATIONS.map((minutes) => ({ value: String(minutes), label: m.minutes(minutes) })), { value: 'custom', label: m.customEnd }]}
            className={customEnd ? 'sm:col-span-2' : undefined}
          />
        ) : null}
        {allDay || customEnd ? <TextField id={`${prefix}-event-end-date`} type="date" label={m.endDate} value={endDate} onChange={(e) => setEndDate(e.target.value)} /> : null}
        {customEnd ? <TextField id={`${prefix}-event-end-time`} type="time" label={m.endTime} value={endTime} onChange={(e) => setEndTime(e.target.value)} /> : null}
        <SelectField id={`${prefix}-event-zone`} label={m.timeZone} value={zone} onChange={(e) => setChosenZone(e.target.value)} options={zones.map((z) => ({ value: z, label: z }))} />
        <SelectField
          id={`${prefix}-event-status`}
          label={m.visibility}
          value={status}
          onChange={(e) => setStatus(e.target.value as 'hidden' | 'published')}
          options={[
            { value: 'hidden', label: m.hiddenOption },
            { value: 'published', label: m.publishedOption },
          ]}
        />
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-800">
        <input id={`${prefix}-event-all-day`} type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
        {m.allDay}
      </label>
      <div>
        <label htmlFor={`${prefix}-event-description`} className="block text-sm font-medium text-slate-800">
          {m.description}
        </label>
        <textarea id={`${prefix}-event-description`} rows={2} maxLength={5000} value={description} onChange={(e) => setDescription(e.target.value)} className={textareaClasses} />
      </div>
      {isSession ? (
        <fieldset className="space-y-3 rounded-lg border border-slate-200 p-3" data-session-form>
          <legend className="px-1 text-sm font-semibold text-slate-800">{sf.heading}</legend>
          {meetOffered && meetStatus ? (
            <div className="space-y-1" data-auto-meet={meetStatus}>
              <label className="flex items-center gap-2 text-sm text-slate-800">
                <input
                  id={`${prefix}-session-auto-meet`}
                  type="checkbox"
                  checked={useMeet}
                  disabled={meetStatus !== 'connected'}
                  aria-describedby={`${prefix}-session-auto-meet-hint`}
                  onChange={(e) => setAutoMeeting(e.target.checked)}
                />
                {sf.autoMeet}
              </label>
              <p id={`${prefix}-session-auto-meet-hint`} className="text-xs text-slate-500">
                {meetStatus === 'connected' ? sf.autoMeetHint : sf.autoMeetUnavailable[meetStatus]}
              </p>
            </div>
          ) : null}
          {teamsOffered && teamsStatus ? (
            <div className="space-y-1" data-auto-teams={teamsStatus}>
              <label className="flex items-center gap-2 text-sm text-slate-800">
                <input
                  id={`${prefix}-session-auto-teams`}
                  type="checkbox"
                  checked={useTeams}
                  disabled={teamsStatus !== 'connected'}
                  aria-describedby={`${prefix}-session-auto-teams-hint`}
                  onChange={(e) => setAutoMeeting(e.target.checked)}
                />
                {sf.autoTeams}
              </label>
              <p id={`${prefix}-session-auto-teams-hint`} className="text-xs text-slate-500">
                {teamsStatus === 'connected' ? sf.autoTeamsHint : sf.autoTeamsUnavailable[teamsStatus]}
              </p>
            </div>
          ) : null}
          {mode === 'asynchronous' ? (
            <p className="text-sm text-slate-600">{sf.asyncNote}</p>
          ) : useMeet || useTeams ? null : (
            <TextField id={`${prefix}-session-join`} inputMode="url" label={joinLabel} hint={joinHint} maxLength={2000} value={joinUrl} onChange={(e) => setJoinUrl(e.target.value)} />
          )}
          {linkOnly ? <p className="text-xs text-slate-500">{t.meetingAccount.form.linkOnly}</p> : null}
          {event?.session?.googleMeet && !linkOnly ? <p className="text-xs text-slate-500">{sf.meetManaged}</p> : null}
          {event?.session?.teamsMeeting && !linkOnly ? <p className="text-xs text-slate-500">{sf.teamsManaged}</p> : null}
          {setting !== null || event?.session?.platform ? (
            <p className="text-xs text-slate-500" data-live-platform={platform}>
              {sf.platformLabel}: {sf.platformNames[platform]}
            </p>
          ) : null}
          {hosting && Date.parse(hostedUntil) > Date.parse(hostedFrom) ? <HostNotice startsAt={hostedFrom} endsAt={hostedUntil} eventId={event?.id} /> : null}
          {options.status === 'ready' ? (
            <>
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-slate-800">{sf.units}</legend>
                <p className="text-xs text-slate-500">{sf.unitsHint}</p>
                {options.units.length === 0 ? (
                  <p className="text-sm text-slate-600">{sf.noUnitsAvailable}</p>
                ) : (
                  <div className="grid gap-1 sm:grid-cols-2">
                    {options.units.map((unit) => (
                      <label key={unit.id} className="flex items-start gap-2 text-sm text-slate-800">
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={unitIds.includes(unit.id)}
                          onChange={(e) => setUnitIds((current) => (e.target.checked ? [...current, unit.id] : current.filter((id) => id !== unit.id)))}
                        />
                        <span className="break-words">{unit.title}</span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
              <SelectField
                id={`${prefix}-session-activity`}
                label={sf.activity}
                value={activityId}
                onChange={(e) => setActivityId(e.target.value)}
                options={[{ value: '', label: sf.activityNone }, ...options.activities.map((activity) => ({ value: activity.id, label: activity.label }))]}
              />
            </>
          ) : options.status === 'error' ? (
            <Alert tone="error">{sf.loadFailed}</Alert>
          ) : (
            <p className="text-sm text-slate-600">{sf.loading}</p>
          )}
        </fieldset>
      ) : null}
      {error ? <Alert tone="error">{error}</Alert> : null}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      {meetError ? <Alert tone="error">{(meetError.teams ? sf.teamsFailed : sf.meetFailed)(describeApiError(meetError.failure, locale))}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size={event ? 'sm' : 'md'} disabled={pending}>
          {pending ? m.creating : event ? m.save : m.create}
        </Button>
        {onClose ? (
          <Button size="sm" variant="secondary" disabled={pending} onClick={onClose}>
            {m.cancel}
          </Button>
        ) : null}
      </div>
    </form>
  );
  if (event) return <div className="rounded-lg border border-slate-200 p-3">{form}</div>;
  return (
    <Card as="section" id="new-event" aria-labelledby={`${prefix}-new-event`} className="scroll-mt-20 space-y-3">
      <h2 id={`${prefix}-new-event`} className="font-semibold text-brand-600">
        {m.heading}
      </h2>
      <p className="text-sm text-slate-600">{m.intro}</p>
      {form}
    </Card>
  );
}
