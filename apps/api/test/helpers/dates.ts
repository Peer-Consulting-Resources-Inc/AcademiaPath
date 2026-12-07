/**
 * AP-QA-10: dates that must stay in the future whenever the suite runs (assignment due dates and late windows that
 * students still submit to, import due dates). Whole minutes, as ISO instants.
 */
const DAY_MS = 86_400_000;

export function futureDate(days: number, from = Date.now()): string {
  return new Date(Math.ceil((from + days * DAY_MS) / 60_000) * 60_000).toISOString();
}
