/**
 * AP-OPS-04 readiness: whether this instance can serve requests that need the database. One `SELECT 1` with a short
 * timeout; the result (success or failure) is reused for at most CACHE_MS, and concurrent requests share one check in
 * flight, so a busy uptime check or load balancer adds at most one query per instance every few seconds. Callers only
 * learn ok / not ok: the failure itself is logged on the server, never returned.
 */
export const READINESS_CACHE_MS = 5_000;
export const READINESS_TIMEOUT_MS = 2_000;

export type ReadinessOptions = {
  /** Runs the database check; resolves when the database answered. */
  probe: () => Promise<unknown>;
  /** The server clock in milliseconds (tests control it). */
  now: () => number;
  timeoutMs?: number;
  /** Called with the reason of a failed check (logged by the caller, never sent to clients). */
  onFailure?: (error: unknown) => void;
};

export function createReadiness({ probe, now, timeoutMs = READINESS_TIMEOUT_MS, onFailure }: ReadinessOptions): () => Promise<boolean> {
  let cached: { ok: boolean; at: number } | null = null;
  let inflight: Promise<boolean> | null = null;

  const check = async (): Promise<boolean> => {
    let timer: NodeJS.Timeout | undefined;
    const attempt = Promise.resolve().then(probe);
    // A check that loses the race keeps running; its eventual failure must never become an unhandled rejection.
    attempt.catch(() => {});
    const timeout = new Promise<never>((_, reject) => {
      // Not unref'd: the pending check must be able to end (it is always cleared once the race settles).
      timer = setTimeout(() => reject(new Error(`Database check timed out after ${timeoutMs} ms`)), timeoutMs);
    });
    try {
      await Promise.race([attempt, timeout]);
      return true;
    } catch (error) {
      onFailure?.(error);
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  return () => {
    const at = now();
    if (cached && at - cached.at >= 0 && at - cached.at < READINESS_CACHE_MS) return Promise.resolve(cached.ok);
    inflight ??= check().then((ok) => {
      cached = { ok, at: now() };
      inflight = null;
      return ok;
    });
    return inflight;
  };
}
