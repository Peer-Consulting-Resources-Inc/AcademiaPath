/**
 * AP-AUDIT-01: what the audit log viewer and its CSV export never show. Since AP-AUDIT-01 the API stores lengths instead
 * of free text (feedbackLength, commentLength, reasonLength), but older rows still hold feedback, review comments and
 * revocation reasons, and the table is append-only, so those rows are never rewritten: their values are replaced by
 * "[redacted]" when they are read. Anything token-, password-, secret-, credential- or API-key-like is masked the same
 * way at any depth, as a safety net (no writer stores such values on purpose). Lengths, counts, ids and every other value
 * are shown unchanged; IP addresses are separate columns and stay visible to administrators.
 */
export const REDACTED = '[redacted]';

/** Free text written by a person about someone else's work or account (exact key names, any letter case). */
const FREE_TEXT_KEYS = new Set(['feedback', 'comment', 'comments', 'reason', 'revocationreason', 'note', 'notes']);
/** Secret-like key names, anywhere in the key (refreshToken, token_hash, passwordHash, clientSecret, apiKey, ...). */
const SECRET_KEY = /token|passw|secret|credential|api[_-]?key|private[_-]?key|cookie|authorization/i;

export function isRedactedKey(key: string): boolean {
  return FREE_TEXT_KEYS.has(key.toLowerCase()) || SECRET_KEY.test(key);
}

/** A copy of `value` with every sensitive key's value (unless null) replaced by "[redacted]", at any depth. */
export function redact<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => redact(item)) as T;
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, child]) => [key, child !== null && child !== undefined && isRedactedKey(key) ? REDACTED : redact(child)]),
  ) as T;
}
