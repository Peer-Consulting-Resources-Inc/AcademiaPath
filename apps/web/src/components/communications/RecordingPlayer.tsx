'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { SessionRecordingPlayback } from '@/lib/api/types';
import { clock, savedPosition, savePosition } from './recordingPosition';

const SPEEDS = [1, 1.25, 1.5, 2];
const SAVE_EVERY_MS = 5_000;
/** New links asked for without the video getting any further; then it is not going to play. */
const MAX_RENEWALS = 2;

type Failure = NonNullable<SessionRecordingPlayback['failure']> | 'browser';
type State = { status: 'loading' | 'ready' | 'renewing' } | { status: 'unavailable'; failure: Failure | null } | { status: 'error'; error: unknown };

/**
 * AP-MEET-08: plays a Teams recording in the page. The browser loads the video from Microsoft, with the short-lived link
 * the API gives after its checks; when that link ends, a new one is asked for and playback goes on from the same place.
 */
export function RecordingPlayer({ eventId, recordingId, userId, title, staff }: { eventId: string; recordingId: string; userId: string; title: string; staff: boolean }) {
  const { t, locale } = useLocale();
  const p = t.communications.recordings.player;
  const { handleUnauthorized } = useSession();
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<State>({ status: 'loading' });
  const [source, setSource] = useState<string | null>(null);
  const [resumedAt, setResumedAt] = useState(0);
  const [speed, setSpeed] = useState(1);
  /** Where to go on, and whether to play, once the video of a new link can be placed there. */
  const pending = useRef<{ at: number; play: boolean } | null>(null);
  const renewals = useRef({ at: -1, count: 0 });
  const savedAt = useRef(0);
  const request = useRef(0);

  const askForLink = useCallback(
    async (at: number, play: boolean) => {
      const current = (request.current += 1);
      pending.current = { at, play };
      try {
        const { url, failure } = await api.recordingPlayback(eventId, recordingId);
        if (current !== request.current) return;
        if (url) {
          setSource(url);
          // Shown before it has loaded anything: a phone saving data or battery waits for the person to press play.
          setState((shown) => (shown.status === 'renewing' ? shown : { status: 'ready' }));
        } else {
          setSource(null);
          setState({ status: 'unavailable', failure });
        }
      } catch (error) {
        if (current !== request.current) return;
        if (isApiError(error, 401)) handleUnauthorized();
        else setState({ status: 'error', error });
      }
    },
    [eventId, recordingId, handleUnauthorized],
  );

  useEffect(() => {
    void askForLink(savedPosition(userId, recordingId), false);
    return () => {
      request.current += 1;
    };
  }, [askForLink, userId, recordingId]);

  const remember = useCallback(() => {
    const element = video.current;
    // Nothing to keep while the video of a new link is still being placed where the last one stopped.
    if (!element || pending.current || element.readyState === 0) return;
    savedAt.current = Date.now();
    savePosition(userId, recordingId, element.currentTime, element.duration);
  }, [userId, recordingId]);
  useEffect(() => {
    window.addEventListener('pagehide', remember);
    return () => window.removeEventListener('pagehide', remember);
  }, [remember]);

  const placed = () => {
    const element = video.current;
    const resume = pending.current;
    if (!element || !resume) return;
    pending.current = null;
    element.playbackRate = speed;
    if (resume.at > 0 && resume.at < element.duration) element.currentTime = resume.at;
    // The link was renewed while playing: go on (the browser may still ask the person to press play).
    if (resume.play) void element.play().catch(() => undefined);
    else if (state.status !== 'renewing' && resume.at > 0) setResumedAt(resume.at);
    setState({ status: 'ready' });
  };

  const failed = () => {
    const element = video.current;
    if (!element || !source) return;
    const at = pending.current?.at ?? element.currentTime;
    const play = Boolean(pending.current?.play) || !element.paused;
    renewals.current = { at, count: Math.abs(at - renewals.current.at) < 1 ? renewals.current.count + 1 : 1 };
    if (renewals.current.count > MAX_RENEWALS) {
      setSource(null);
      setState({ status: 'unavailable', failure: 'browser' });
      return;
    }
    setState({ status: 'renewing' });
    void askForLink(at, play);
  };

  const again = () => {
    renewals.current = { at: -1, count: 0 };
    setState({ status: 'loading' });
    void askForLink(pending.current?.at ?? savedPosition(userId, recordingId), false);
  };
  const changeSpeed = (value: number) => {
    setSpeed(value);
    if (video.current) video.current.playbackRate = value;
  };

  const playable = state.status === 'ready' || state.status === 'renewing';
  return (
    <div className="space-y-3" data-recording-player={state.status}>
      {/* The same element stays for every link, so a phone lets it go on playing after a renewal. */}
      <video
        ref={video}
        src={source ?? undefined}
        controls
        controlsList="nodownload"
        playsInline
        preload="metadata"
        aria-label={title}
        hidden={!playable}
        className="aspect-video max-h-[70vh] w-full rounded-lg bg-black"
        onContextMenu={(event) => event.preventDefault()}
        onLoadedMetadata={placed}
        onError={failed}
        onTimeUpdate={() => {
          if (Date.now() - savedAt.current >= SAVE_EVERY_MS) remember();
        }}
        onPause={remember}
        onSeeked={remember}
        onEnded={remember}
        onRateChange={(event) => {
          if (!pending.current && event.currentTarget.readyState > 0) setSpeed(event.currentTarget.playbackRate);
        }}
      />
      <div role="status" className="text-sm text-slate-600">
        {state.status === 'loading' ? p.loading : state.status === 'renewing' ? p.renewing : null}
      </div>
      {playable ? (
        <>
          {resumedAt > 0 ? (
            <p className="flex flex-wrap items-center gap-2 text-sm text-slate-700" data-recording-resumed={resumedAt}>
              {p.resumed(clock(resumedAt))}
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  if (video.current) video.current.currentTime = 0;
                  setResumedAt(0);
                }}
              >
                {p.restart}
              </Button>
            </p>
          ) : null}
          <div role="group" aria-label={p.speed} className="flex flex-wrap items-center gap-2" data-recording-speed={speed}>
            <span aria-hidden="true" className="text-sm font-medium text-slate-800">
              {p.speed}
            </span>
            {SPEEDS.map((value) => (
              <Button key={value} size="sm" variant={value === speed ? 'primary' : 'secondary'} aria-pressed={value === speed} onClick={() => changeSpeed(value)}>
                {value.toLocaleString(locale)}x
              </Button>
            ))}
          </div>
        </>
      ) : null}
      {state.status === 'unavailable' ? (
        <div className="space-y-3" data-recording-unavailable={state.failure ?? ''}>
          <Alert tone={staff ? 'error' : 'info'}>
            <span className="block font-medium">{p.unavailable}</span>
            {staff ? null : <span className="block">{p.unavailableHelp}</span>}
          </Alert>
          {staff && state.failure ? (
            <Alert tone="info">
              <span className="block font-medium">{p.staffReason}</span>
              <span className="block">{p.failures[state.failure]}</span>
              <span className="block">{p.staffHelp}</span>
            </Alert>
          ) : null}
        </div>
      ) : null}
      {state.status === 'error' ? <Alert tone="error">{describeApiError(state.error, locale)}</Alert> : null}
      {state.status === 'unavailable' || state.status === 'error' ? (
        <Button variant="secondary" onClick={again}>
          {p.tryAgain}
        </Button>
      ) : null}
    </div>
  );
}
