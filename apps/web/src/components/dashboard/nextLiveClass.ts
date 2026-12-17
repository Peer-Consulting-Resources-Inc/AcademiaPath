/**
 * AP-UI-05: the student home's "Next live class": the next calendar event that is a teaching session (AP-045), not
 * cancelled and not yet over. Ordinary course events (an exam date, a reminder) never count. Relative imports only, so
 * the static tests can load it without the app.
 */
import { joinPhase, type JoinTiming } from '../communications/joinWindow';

export type LiveClassCandidate = JoinTiming & { session: unknown; status: string };

export function nextLiveClass<T extends LiveClassCandidate>(events: readonly T[], now: Date): T | null {
  return (
    events
      .filter((event) => event.session !== null && event.session !== undefined && event.status !== 'cancelled' && joinPhase(event, now) !== 'ended')
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0] ?? null
  );
}
