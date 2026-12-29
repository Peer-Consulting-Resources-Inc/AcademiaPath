'use client';

import { useLocale } from '@/components/i18n/LocaleProvider';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import type { Announcement, AnnouncementStatus, CalendarEvent } from '@/lib/api/types';
import type { Locale } from '@/lib/i18n/messages';
import { dateInZone, formatInZone, formatPlainDate, institutionZone, intlLocale } from '@/lib/timeZone';

/** Display helpers for announcements and calendar events (AP-025), on the time zone rule of lib/timeZone. */

/** When an event happens: all-day dates, or start–end in the event's own zone (named). */
export function formatEventWhen(event: Pick<CalendarEvent, 'allDay' | 'startDate' | 'endDate' | 'startsAt' | 'endsAt' | 'timeZone'>, locale: Locale, allDayLabel: string): string {
  if (event.allDay && event.startDate && event.endDate) {
    const start = formatPlainDate(event.startDate, locale);
    return event.startDate === event.endDate ? `${start} · ${allDayLabel}` : `${start} – ${formatPlainDate(event.endDate, locale)} · ${allDayLabel}`;
  }
  const format = new Intl.DateTimeFormat(intlLocale(locale), { timeZone: event.timeZone, dateStyle: 'medium', timeStyle: 'short' });
  return `${format.formatRange(new Date(event.startsAt), new Date(event.endsAt))} (${event.timeZone})`;
}

/** The agenda day an event belongs to: its first date (all-day) or its start date in the display zone. */
export const eventDay = (event: CalendarEvent, zone: string) => (event.allDay && event.startDate ? event.startDate : dateInZone(event.startsAt, zone));

const STATUS_TONES: Record<AnnouncementStatus, BadgeTone> = { draft: 'neutral', scheduled: 'warning', published: 'success', archived: 'neutral' };

export function AnnouncementStatusBadge({ status }: { status: AnnouncementStatus }) {
  const { t } = useLocale();
  return (
    <span data-announcement-status={status}>
      <Badge tone={STATUS_TONES[status]}>{t.communications.announcements.status[status]}</Badge>
    </span>
  );
}

const EVENT_TONES: Record<CalendarEvent['status'], BadgeTone> = { hidden: 'neutral', published: 'success', cancelled: 'warning' };

export function EventStatusBadge({ status }: { status: CalendarEvent['status'] }) {
  const { t } = useLocale();
  return (
    <span data-event-status={status}>
      <Badge tone={EVENT_TONES[status]}>{t.communications.calendar.status[status]}</Badge>
    </span>
  );
}

/** User-written text, always rendered as plain text (React escapes it); line breaks are kept. */
export function PlainText({ text, className }: { text: string; className?: string }) {
  return <p className={`break-words whitespace-pre-wrap ${className ?? ''}`}>{text}</p>;
}

/** A one-line description of where an announcement or event comes from. */
export function SourceLabel({ item }: { item: Pick<Announcement, 'scope' | 'course'> }) {
  const { t } = useLocale();
  return <span className="text-xs font-medium text-slate-500">{item.scope === 'institution' ? t.communications.announcements.institution : item.course?.code}</span>;
}

/** When an announcement became (or becomes) visible, in the institution's zone. */
export function announcementDate(item: Announcement, locale: Locale, zone = institutionZone()): string {
  return formatInZone(item.publishAt ?? item.createdAt, zone, locale);
}
