/**
 * AP-UI-05 unit test (no browser or server needed): the student home's "Next live class" counts only teaching sessions.
 *   cd apps/api && node --import tsx --test ../../e2e/next-live-class.test.ts
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nextLiveClass } from '../apps/web/src/components/dashboard/nextLiveClass.ts';

const NOW = new Date('2026-12-15T15:00:00Z');
const at = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const SESSION = { number: 1, deliveryMode: 'live_online', joinUrl: null };
const event = (id: string, startsIn: number, extra: { session?: unknown; status?: string; hours?: number } = {}) => ({
  id,
  title: id,
  allDay: false,
  startsAt: at(startsIn),
  endsAt: at(startsIn + (extra.hours ?? 1)),
  startDate: null,
  endDate: null,
  timeZone: 'America/Lima',
  status: extra.status ?? 'published',
  session: 'session' in extra ? extra.session : SESSION,
});

describe('next live class (AP-UI-05)', () => {
  it('counts only calendar events that are teaching sessions', () => {
    const events = [event('exam reminder', 1, { session: null }), event('session 2', 48), event('review', 5, { session: null })];
    assert.equal(nextLiveClass(events, NOW)?.id, 'session 2');
  });

  it('is null when no teaching session is coming up (the tile is then not shown)', () => {
    assert.equal(nextLiveClass([], NOW), null);
    assert.equal(nextLiveClass([event('ordinary event', 2, { session: null })], NOW), null);
    assert.equal(nextLiveClass([event('cancelled session', 2, { status: 'cancelled' })], NOW), null);
    assert.equal(nextLiveClass([event('finished session', -3, { hours: 1 })], NOW), null);
  });

  it('takes the earliest session that is not over, including one that is live now', () => {
    const events = [event('later', 30), event('live now', -0.5, { hours: 2 }), event('tomorrow', 24)];
    assert.equal(nextLiveClass(events, NOW)?.id, 'live now');
    assert.equal(nextLiveClass([event('later', 30), event('tomorrow', 24)], NOW)?.id, 'tomorrow');
  });
});
