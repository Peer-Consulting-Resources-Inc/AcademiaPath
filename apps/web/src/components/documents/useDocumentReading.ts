'use client';

import { useCallback, useEffect, useEffectEvent, useState } from 'react';
import { useSession } from '@/components/session/SessionProvider';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { DocumentReading } from '@/lib/api/types';

/** Between two requests when the last one read nothing: another page or instance is reading this document. */
const WAIT_MS = 2_000;
/** A dropped connection does not stop a reading that takes minutes; a request that fails this often in a row does. */
const MAX_FAILURES = 3;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * AP-REBUILD-01B: goes on reading a module PDF while this page is open. The API reads a few pages per request and keeps
 * them, so closing the page only pauses the reading. `drive` is for people who may edit the course; others see how far it
 * was when the page loaded. `onFinished` runs once when the last page is read (or the API gave up).
 */
export function useDocumentReading(courseId: string, activityId: string | null, reading: DocumentReading | null, drive: boolean, onFinished: () => void | Promise<void>) {
  const { getCsrfToken, handleUnauthorized } = useSession();
  const [latest, setLatest] = useState<{ activityId: string; reading: DocumentReading } | null>(null);
  const [failure, setFailure] = useState<{ activityId: string; error: unknown } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const finished = useEffectEvent(onFinished);
  const active = activityId !== null && reading?.status === 'reading' && drive;

  useEffect(() => {
    if (!active || activityId === null) return;
    let current = true;
    void (async () => {
      let pagesRead = -1;
      let failures = 0;
      while (current) {
        try {
          const next = await api.readDocumentPages(courseId, activityId, await getCsrfToken());
          if (!current) return;
          failures = 0;
          setLatest({ activityId, reading: next });
          if (next.status !== 'reading') return void finished();
          if (next.pagesRead === pagesRead) await wait(WAIT_MS);
          pagesRead = next.pagesRead;
        } catch (error) {
          if (!current) return;
          if (isApiError(error, 401)) handleUnauthorized();
          failures += 1;
          const passing = !isApiError(error) || error.status === 429 || error.status >= 500;
          if (!passing || failures >= MAX_FAILURES) return setFailure({ activityId, error });
          await wait(WAIT_MS * failures);
        }
      }
    })();
    return () => {
      current = false;
    };
  }, [active, activityId, attempt, courseId, getCsrfToken, handleUnauthorized]);

  const resume = useCallback(() => {
    setFailure(null);
    setAttempt((value) => value + 1);
  }, []);
  const known = latest && latest.activityId === activityId && reading?.status === 'reading' && latest.reading.pagesRead >= reading.pagesRead ? latest.reading : reading;
  return { reading: known, error: failure && failure.activityId === activityId ? failure.error : null, resume };
}
