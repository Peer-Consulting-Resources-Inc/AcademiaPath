import type { ProblemDetails } from './types';

/** Same-origin path; Next.js proxies it to the API (see next.config.ts). */
export const API_BASE = '/api/v1';

/**
 * AP-FIX-02: dispatched on `window` when a write is refused because the page's CSRF token no longer matches the session
 * cookie, which happens when this browser signed in as someone else (or signed out and in) in another tab. The session
 * provider then offers to reload; the API's check itself is unchanged.
 */
export const SESSION_CHANGED_EVENT = 'academiapath:session-changed';

/** A non-2xx API response, with the RFC 9457 problem details when the API sent them. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  /** What the API found wrong, by field; empty when the problem names none. */
  readonly errors: NonNullable<ProblemDetails['errors']>;

  constructor(status: number, problem: ProblemDetails | null) {
    super(problem?.detail ?? `Request failed with status ${status}.`);
    this.name = 'ApiError';
    this.status = status;
    this.code = problem?.code;
    this.errors = problem?.errors ?? [];
    if (status === 403 && this.code === 'CSRF_TOKEN_INVALID' && typeof window !== 'undefined') window.dispatchEvent(new Event(SESSION_CHANGED_EVENT));
  }
}

export function isApiError(error: unknown, status?: number): error is ApiError {
  return error instanceof ApiError && (status === undefined || error.status === status);
}

function isProblem(value: unknown): value is ProblemDetails {
  return typeof value === 'object' && value !== null && 'status' in value && 'code' in value;
}

/** `keepalive`: the request outlives the page (its body must stay below 64 KiB, a browser limit). */
type RequestOptions = { body?: unknown; csrfToken?: string; signal?: AbortSignal; keepalive?: boolean };

/**
 * Sends a same-origin request. The HttpOnly session cookie is attached by the browser and is
 * never read or stored by script. Responses are never cached.
 */
export async function apiRequest<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.csrfToken) headers['x-csrf-token'] = options.csrfToken;

  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
    keepalive: options.keepalive,
  });

  if (response.status === 204) return undefined as T;
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, isProblem(data) ? data : null);
  return data as T;
}

/**
 * Same-origin multipart upload (the browser sets the multipart boundary). Like apiRequest, the session
 * cookie is attached by the browser and the CSRF token comes from memory.
 */
export async function apiUpload<T>(path: string, form: FormData, csrfToken: string, method: 'POST' | 'PUT' = 'POST'): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { accept: 'application/json', 'x-csrf-token': csrfToken },
    credentials: 'same-origin',
    cache: 'no-store',
    body: form,
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, isProblem(data) ? data : null);
  return data as T;
}
