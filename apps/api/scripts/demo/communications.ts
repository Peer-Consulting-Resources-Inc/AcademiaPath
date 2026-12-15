/**
 * DEVELOPMENT ONLY — AP-025 demo announcements and calendar events, created through the real API as the
 * ITIL instructor and the administrator. Idempotent: everything is found by title before it is created.
 * Dates are relative to when the seed runs (re-seeding a fresh database regenerates upcoming dates):
 * the scheduled announcement publishes three days later at 08:00 Lima time, and the review session is two
 * days later from 19:00 to 20:30 Lima time. The institutional event (and the announcement's text) is the end
 * date of the demo term as stored, so it matches an existing term. Existing events are looked up from that
 * term's start until after now, so a later re-run finds them (AP-QA-10).
 */
import { dateIn, startOfDay } from '../../src/calendar/time.js';
import type { Actor } from './api.js';
import { addDays, queryWindows, spanishDayMonth, type TermPeriod } from './dates.js';

const ZONE = 'America/Lima';
const DAY = 86_400_000;
type Ref = { id: string; title: string };
type Tally = (kind: string, created: boolean) => void;

export const DEMO_COMMUNICATIONS = {
  courseCode: 'ITIL4-F-2026-2-A',
  welcome: {
    title: 'Bienvenidos al módulo de práctica',
    body: 'Esta semana practicamos con el cuestionario del módulo 3 y la tarea sobre la cadena de valor.\nRevisen la lectura "Incident and problem management" antes de la sesión de repaso.',
  },
  scheduled: {
    title: 'Recordatorio: entrega de la tarea',
    body: 'Recuerden entregar la tarea "Mapping a service to the value chain" antes de la fecha límite. Las entregas tardías no se aceptan.',
  },
  institution: {
    title: 'Cierre del semestre 2026-2',
    body: (endsOn: string) => `El semestre 2026-2 termina el ${spanishDayMonth(endsOn)}. Las notas finales se publican en cada curso.`,
  },
  courseEvent: { title: 'Sesión de repaso en vivo: ITIL 4', description: 'Repaso de los módulos 1 a 3 y preguntas sobre la tarea.' },
  /** On the demo term's last day. */
  institutionEvent: { title: 'Fin del semestre 2026-2' },
} as const;

export async function seedCommunications(actors: { instructor: Actor; admin: Actor }, courseId: string, tally: Tally, when: { now: Date; term: TermPeriod }) {
  const { instructor, admin } = actors;
  const { now, term } = when;
  const d = DEMO_COMMUNICATIONS;

  const courseAnnouncements = await instructor.listAll<Ref>(`/courses/${courseId}/announcements?status=all`);
  const ensureAnnouncement = async (actor: Actor, existing: Ref[], create: string, spec: { title: string; body: string }, publish: object, pinned = false) => {
    if (existing.some((item) => item.title === spec.title)) return tally('announcements', false);
    const created = await actor.call<Ref>('POST', create, { title: spec.title, body: spec.body, pinned });
    await actor.call('POST', `/announcements/${created.id}/publish`, publish);
    tally('announcements', true);
  };
  await ensureAnnouncement(instructor, courseAnnouncements, `/courses/${courseId}/announcements`, d.welcome, {}, true);
  const scheduledDate = dateIn(new Date(now.getTime() + 3 * DAY), ZONE);
  await ensureAnnouncement(instructor, courseAnnouncements, `/courses/${courseId}/announcements`, d.scheduled, { publishAt: `${scheduledDate}T08:00:00-05:00` });
  await ensureAnnouncement(admin, await admin.listAll<Ref>('/announcements?status=all'), '/announcements', { title: d.institution.title, body: d.institution.body(term.endsOn) }, {});

  // From 30 days before the demo term started until a year after now: an event created by any earlier run is found.
  const windows = queryWindows(startOfDay(addDays(term.startsOn, -30), ZONE), new Date(now.getTime() + 365 * DAY));
  const courseEvents: Ref[] = [];
  const institutionEvents: Ref[] = [];
  for (const { from, to } of windows) {
    const range = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    courseEvents.push(...(await instructor.call<{ events: Ref[] }>('GET', `/courses/${courseId}/calendar?${range}`)).events);
    institutionEvents.push(...(await admin.call<{ items: Ref[] }>('GET', `/calendar/events?${range}`)).items);
  }
  if (courseEvents.some((event) => event.title === d.courseEvent.title)) tally('calendar events', false);
  else {
    const date = dateIn(new Date(now.getTime() + 2 * DAY), ZONE);
    await instructor.call('POST', `/courses/${courseId}/calendar/events`, {
      ...d.courseEvent,
      allDay: false,
      startsAt: `${date}T19:00:00-05:00`,
      endsAt: `${date}T20:30:00-05:00`,
      timeZone: ZONE,
      status: 'published',
      // AP-UI-05: a teaching session (a live class), so the student home's "Next live class" shows it.
      session: { number: 1, deliveryMode: 'live_online' },
    });
    tally('calendar events', true);
  }
  if (institutionEvents.some((event) => event.title === d.institutionEvent.title)) tally('calendar events', false);
  else {
    await admin.call('POST', '/calendar/events', {
      title: d.institutionEvent.title,
      description: 'Último día del semestre académico 2026-2.',
      allDay: true,
      startDate: term.endsOn,
      endDate: term.endsOn,
      timeZone: ZONE,
      status: 'published',
    });
    tally('calendar events', true);
  }
}
