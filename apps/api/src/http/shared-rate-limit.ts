/**
 * AP-P1-CLOSE: a `@fastify/rate-limit` store that counts the attempts of selected routes (sign-in and account
 * activation) in PostgreSQL, so every API instance enforces the same limit. Before, each instance counted in its own
 * memory, and N instances allowed N times the attempts. Every other rate-limited route keeps the plugin's own
 * per-instance memory store, unchanged.
 *
 * Semantics match the memory store: fixed windows that open at the first attempt and last `timeWindow`, the count
 * includes refused attempts, and the plugin compares it with the route's own limit. One statement increments a
 * counter atomically (INSERT ... ON CONFLICT DO UPDATE), so simultaneous attempts on any instances are each counted
 * exactly once, and it restarts a window that has ended. Rows hold only the SHA-256 digest of the route and the
 * plugin's key (which contains the client address and, for sign-in, the email). A second statement then deletes up
 * to SHARED_RATE_LIMIT_PRUNE_BATCH expired rows without waiting on any lock (SKIP LOCKED), so no job is needed and
 * attempts never block each other there.
 *
 * When the database cannot be reached, the attempt is counted in this instance's memory instead (the behaviour
 * before AP-P1-CLOSE) and a warning is logged; the request then fails or succeeds exactly as it did before.
 */
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { sql } from 'drizzle-orm';
import type { Database } from '../db/client.js';

type IncrResult = { current: number; ttl: number };
type IncrCallback = (error: Error | null, result?: IncrResult) => void;

/** The store interface of `@fastify/rate-limit` (11.x). */
export type RateLimitStore = {
  incr(key: string, callback: IncrCallback, timeWindow: number, max: number): void;
  child(params: StoreParams): RateLimitStore;
};

/**
 * What the plugin passes to `new Store(...)` and `child(...)`: the merged rate-limit settings (and, per route, the
 * route). AP-ENROLL-02: a second limit on a route, made with `fastify.rateLimit({...})` (the plugin gives it no route),
 * names its route in `sharedRoute` to be counted in the database too.
 */
type StoreParams = { continueExceeding?: boolean; exponentialBackoff?: boolean; cache?: number; routeInfo?: { url?: string }; sharedRoute?: string };

type LocalStoreCtor = new (continueExceeding?: boolean, exponentialBackoff?: boolean, cache?: number) => RateLimitStore;

// The plugin's own memory store (what every limited route used before), loaded from the installed plugin version.
const LocalStore = createRequire(import.meta.url)('@fastify/rate-limit/store/LocalStore') as LocalStoreCtor;

/** At most this many expired counters are deleted per attempt. */
export const SHARED_RATE_LIMIT_PRUNE_BATCH = 100;

export type SharedRateLimitOptions = {
  db: Database;
  /** The API server clock (tests control it). */
  now: () => Date;
  /** Full URLs (with the /api/v1 prefix) of the routes whose attempts are counted in the database. */
  routes: ReadonlySet<string>;
  /** Called when the database store fails and the attempt is counted in this instance's memory instead. */
  onUnavailable: (error: unknown, route: string) => void;
};

/** The stored key: no email or IP address is kept, only a digest that still separates routes and clients. */
function digest(route: string, key: string): string {
  return createHash('sha256').update(`${route}\n${key}`).digest('hex');
}

class PostgresRateLimitStore implements RateLimitStore {
  constructor(
    private readonly options: SharedRateLimitOptions,
    private readonly route: string,
    private readonly fallback: RateLimitStore,
  ) {}

  incr(key: string, callback: IncrCallback, timeWindow: number, max: number): void {
    this.count(key, timeWindow).then(
      (result) => callback(null, result),
      (error: unknown) => {
        this.options.onUnavailable(error, this.route);
        this.fallback.incr(key, callback, timeWindow, max);
      },
    );
  }

  child(): RateLimitStore {
    return this;
  }

  private async count(key: string, timeWindow: number): Promise<IncrResult> {
    const { db } = this.options;
    const now = this.options.now();
    const expiresAt = new Date(now.getTime() + timeWindow);
    const id = digest(this.route, key);
    const { rows } = await db.execute<{ hits: number; expires_at: Date | string }>(sql`
      INSERT INTO auth_rate_limits AS counter (key, hits, expires_at)
      VALUES (${id}, 1, ${expiresAt})
      ON CONFLICT (key) DO UPDATE SET
        hits = CASE WHEN counter.expires_at <= ${now} THEN 1 ELSE counter.hits + 1 END,
        expires_at = CASE WHEN counter.expires_at <= ${now} THEN excluded.expires_at ELSE counter.expires_at END
      RETURNING hits, expires_at`);
    const row = rows[0];
    if (!row) throw new Error('The rate-limit counter was not returned');
    // Pruning is housekeeping: its failure never changes the answer.
    await db
      .execute(sql`
        DELETE FROM auth_rate_limits WHERE key IN (
          SELECT key FROM auth_rate_limits WHERE expires_at <= ${now}
          LIMIT ${SHARED_RATE_LIMIT_PRUNE_BATCH} FOR UPDATE SKIP LOCKED)`)
      .catch(() => undefined);
    return { current: Number(row.hits), ttl: Math.max(0, new Date(row.expires_at).getTime() - now.getTime()) };
  }
}

/** The `store` option of `@fastify/rate-limit`: the database store for `options.routes`, the memory store elsewhere. */
export function sharedRateLimitStore(options: SharedRateLimitOptions): new (params: StoreParams) => RateLimitStore {
  return class SharedRateLimitStore implements RateLimitStore {
    private readonly local: RateLimitStore;

    constructor(params: StoreParams) {
      this.local = new LocalStore(params.continueExceeding, params.exponentialBackoff, params.cache);
    }

    incr(key: string, callback: IncrCallback, timeWindow: number, max: number): void {
      this.local.incr(key, callback, timeWindow, max);
    }

    child(params: StoreParams): RateLimitStore {
      const local = new LocalStore(params.continueExceeding, params.exponentialBackoff, params.cache);
      const route = params.routeInfo?.url || params.sharedRoute;
      return route && options.routes.has(route) ? new PostgresRateLimitStore(options, route, local) : local;
    }
  };
}
