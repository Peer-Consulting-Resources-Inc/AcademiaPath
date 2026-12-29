'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { Button } from '@/components/ui/Button';
import { isApiError, SESSION_CHANGED_EVENT } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { CurrentUser, LoginRequest } from '@/lib/api/types';
import { setInstitutionZone } from '@/lib/timeZone';

export type SessionState =
  | { status: 'loading' }
  /** `expired`: a signed-in session ended (401 from the API), so the login page can say so. */
  | { status: 'unauthenticated'; reason?: 'expired' | 'signedOut' }
  | { status: 'authenticated'; user: CurrentUser };

type SessionContextValue = {
  session: SessionState;
  signIn: (credentials: LoginRequest) => Promise<CurrentUser>;
  signOut: () => Promise<void>;
  /** CSRF token for the current session. Kept in memory only; fetched from the API after a reload. */
  getCsrfToken: () => Promise<string>;
  /** Call when an API request returns 401 (expired, revoked or missing session). */
  handleUnauthorized: () => void;
};

const SessionContext = createContext<SessionContextValue | null>(null);

/**
 * Session state derived from GET /api/v1/me. The session token itself lives only in the HttpOnly
 * cookie; nothing about the session is written to localStorage or sessionStorage. Client-side
 * state only shapes the UI; the API enforces every permission.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState>({ status: 'loading' });
  const csrfToken = useRef<string | null>(null);
  /** AP-FIX-02: a write was refused because the session cookie changed in another tab (see SESSION_CHANGED_EVENT). */
  const [sessionChanged, setSessionChanged] = useState(false);
  const { t } = useLocale();

  useEffect(() => {
    const changed = () => {
      // The token in memory belongs to the previous session; nothing is retried, the person reloads.
      csrfToken.current = null;
      setSessionChanged(true);
    };
    window.addEventListener(SESSION_CHANGED_EVENT, changed);
    return () => window.removeEventListener(SESSION_CHANGED_EVENT, changed);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .me()
      .then(({ user, timeZone }) => {
        // Before any signed-in page is shown, so every time on it uses the institution's zone.
        setInstitutionZone(timeZone);
        if (!cancelled) setSession({ status: 'authenticated', user });
      })
      .catch(() => {
        // Fail closed: any error (401, network, server) means "not signed in" for the UI.
        if (!cancelled) setSession({ status: 'unauthenticated' });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const signIn = useCallback(async (credentials: LoginRequest) => {
    const result = await api.login(credentials);
    csrfToken.current = result.csrfToken;
    setInstitutionZone(result.timeZone);
    setSession({ status: 'authenticated', user: result.user });
    return result.user;
  }, []);

  const handleUnauthorized = useCallback(() => {
    csrfToken.current = null;
    setSession((current) => ({ status: 'unauthenticated', reason: current.status === 'authenticated' ? 'expired' : undefined }));
  }, []);

  const getCsrfToken = useCallback(async () => {
    if (csrfToken.current) return csrfToken.current;
    const { csrfToken: token } = await api.csrfToken();
    csrfToken.current = token;
    return token;
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api.logout(await getCsrfToken());
    } catch (error) {
      // A 401 means the session already ended; anything else is reported to the caller.
      if (!isApiError(error, 401)) throw error;
    }
    csrfToken.current = null;
    setSession({ status: 'unauthenticated', reason: 'signedOut' });
  }, [getCsrfToken]);

  const value = useMemo(
    () => ({ session, signIn, signOut, getCsrfToken, handleUnauthorized }),
    [session, signIn, signOut, getCsrfToken, handleUnauthorized],
  );
  return (
    <SessionContext.Provider value={value}>
      {sessionChanged ? (
        <div
          role="alert"
          data-session-changed
          className="fixed inset-x-0 top-0 z-50 flex flex-wrap items-center justify-center gap-3 border-b border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 shadow"
        >
          <span>{t.errors.sessionChanged}</span>
          <Button size="sm" variant="secondary" onClick={() => window.location.reload()}>
            {t.errors.reload}
          </Button>
        </div>
      ) : null}
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}

export const SYSTEM_ROLE_LABELS: Record<CurrentUser['systemRole'], string> = {
  administrator: 'Administrator',
  user: 'User',
};
