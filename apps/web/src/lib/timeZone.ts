import type { Locale } from '@/lib/i18n/messages';

/**
 * AP-REBUILD-01 C1: the one time zone rule. Every time on screen is shown in the institution's time zone and names it,
 * whatever zone the device is in, so a deadline reads the same on every page and for everyone; the times staff type are
 * in that zone too. A calendar event created in another zone keeps its own, also named. Dates without a time are that
 * zone's calendar days. The API reports the zone with the session (`GET /me`) and decides every deadline.
 */
const DAY = 86_400_000;

/** The API's own default; used until the session is known (for example on the activation page). */
let institution = 'America/Lima';
export const institutionZone = () => institution;
export function setInstitutionZone(zone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    institution = zone;
  } catch {
    // An old browser that does not know the zone keeps the default, which is always named.
  }
}

const COMMON_ZONES = ['America/Lima', 'America/Bogota', 'America/Santiago', 'America/Mexico_City', 'America/New_York', 'Europe/Madrid', 'UTC'];
/** Zones a form offers: the institution's first, then the usual ones, and the current value when it is another. */
export const zoneOptions = (current?: string) => [...new Set([...(current && !COMMON_ZONES.includes(current) ? [current] : []), institution, ...COMMON_ZONES])];

export const intlLocale = (locale: Locale) => (locale === 'es' ? 'es-PE' : 'en-US');

function zoneParts(instant: Date, zone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? '0');
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

/** Minutes the zone is ahead of UTC at that instant (Lima: -300). */
function offsetMinutes(instant: Date, zone: string): number {
  const p = zoneParts(instant, zone);
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - instant.getTime()) / 60_000);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A wall-clock date and time in a zone as an RFC 3339 instant with that zone's explicit offset. */
export function wallTimeToInstant(date: string, time: string, zone: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1, hh ?? 0, mm ?? 0);
  let offset = offsetMinutes(new Date(guess), zone);
  offset = offsetMinutes(new Date(guess - offset * 60_000), zone);
  const sign = offset < 0 ? '-' : '+';
  const abs = Math.abs(offset);
  return `${date}T${pad(hh ?? 0)}:${pad(mm ?? 0)}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** The calendar date and wall-clock time of an instant in a zone (to prefill forms). */
export function instantToWall(iso: string, zone: string): { date: string; time: string } {
  const p = zoneParts(new Date(iso), zone);
  return { date: `${p.year}-${pad(p.month)}-${pad(p.day)}`, time: `${pad(p.hour)}:${pad(p.minute)}` };
}

/** `datetime-local` value, in the institution's zone, for an ISO timestamp. */
export function toZonedInput(iso: string | null): string {
  if (!iso) return '';
  const { date, time } = instantToWall(iso, institution);
  return `${date}T${time}`;
}

/** ISO timestamp for a `datetime-local` value typed in the institution's zone, or null when empty or invalid. */
export function fromZonedInput(value: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(value);
  if (!match || Number.isNaN(Date.parse(`${value}Z`))) return null;
  return new Date(wallTimeToInstant(match[1]!, match[2]!, institution)).toISOString();
}

export const dateInZone = (iso: string, zone: string) => instantToWall(iso, zone).date;
export const todayIn = (zone: string) => dateInZone(new Date().toISOString(), zone);
export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/** A plain calendar date (YYYY-MM-DD), the same in every browser zone. */
export function formatPlainDate(date: string, locale: Locale, weekday = false): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString(intlLocale(locale), {
    timeZone: 'UTC',
    ...(weekday ? { weekday: 'long' } : {}),
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

/** Date and time of an instant in a named zone, followed by the zone. */
export function formatInZone(iso: string, zone: string, locale: Locale): string {
  const text = new Date(iso).toLocaleString(intlLocale(locale), { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' });
  return `${text} (${zone})`;
}

export function formatTimeInZone(iso: string, zone: string, locale: Locale): string {
  return new Date(iso).toLocaleTimeString(intlLocale(locale), { timeZone: zone, hour: '2-digit', minute: '2-digit' });
}
