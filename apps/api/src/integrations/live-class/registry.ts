/**
 * AP-MEET-03: the live-class providers, and the dispatch to the one that holds a class's meeting. Kept apart from
 * provider.ts (the interface) so the providers can import the interface without a cycle.
 */
import type { Database } from '../../db/client.js';
import { googleMeetProvider } from '../google-meet/provider.js';
import { microsoftTeamsProvider } from '../microsoft-teams/provider.js';
import type { ConnectedPlatform, EventRecord, LiveClassProvider, LiveContext, Transaction } from './provider.js';

export const PROVIDERS: Record<ConnectedPlatform, LiveClassProvider> = { google_meet: googleMeetProvider, microsoft_teams: microsoftTeamsProvider };
const ALL = Object.values(PROVIDERS);

/** The provider whose meeting a class has (a class has at most one meeting), or null. */
export async function providerOfEvent(reader: Pick<Database, 'select'>, eventId: string): Promise<LiveClassProvider | null> {
  for (const provider of ALL) if ((await provider.meetingsOf(reader, [eventId])).has(eventId)) return provider;
  return null;
}

/** A class changed: its meeting follows (cancelled when the class was cancelled, else updated). */
export async function followClassChange(ctx: LiveContext, tx: Transaction, previous: EventRecord, row: EventRecord): Promise<void> {
  if (!row.sessionMode && !previous.sessionMode) return;
  const provider = await providerOfEvent(tx, row.id);
  if (!provider) return;
  if (row.status === 'cancelled' && previous.status !== 'cancelled') await provider.cancelMeeting(ctx, tx, row);
  else await provider.updateMeeting(ctx, tx, previous, row);
}

/** A class is being deleted: its meeting is cancelled at the provider first. */
export async function followClassDeletion(ctx: LiveContext, tx: Transaction, row: EventRecord): Promise<void> {
  const provider = await providerOfEvent(tx, row.id);
  if (provider) await provider.cancelMeeting(ctx, tx, row);
}

/** On a page load, every provider imports the recordings of its classes the viewer may see (throttled, never throws). */
export async function importRecordingsOnVisit(ctx: LiveContext, events: readonly EventRecord[], viewer: { staff: boolean }): Promise<void> {
  for (const provider of ALL) await provider.importRecordingsOnVisit(ctx, events, viewer);
}
