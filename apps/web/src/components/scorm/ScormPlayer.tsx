'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError } from '@/components/session/useCsrfAction';
import { Button } from '@/components/ui/Button';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { ScormLaunch } from '@/lib/api/types';

/** The same sandbox as the API's Content-Security-Policy: no allow-same-origin and no top navigation, ever. */
const SANDBOX = 'allow-scripts allow-forms allow-popups';
/** How the package's window gets its first values (apps/api/src/scorm/runtime-script.ts reads them from its name). */
const NAME_PREFIX = 'academiapath-scorm:';
const SAVE_AFTER_MS = 5_000;
const RETRY_AFTER_MS = 10_000;
/** How long closing waits for the package. */
const LEAVE_MS = 1_500;
/** One request, within the API's limits (5,000 values, 2 MB). */
const BATCH_VALUES = 2_000;
const BATCH_CHARS = 1_000_000;
/** Browsers let a request outlive its page only while its body is below 64 KiB. */
const KEEPALIVE_CHARS = 20_000;

type Status = 'ready' | 'saving' | 'saved' | 'finished' | 'retrying';
type Value = { element: string; value: string };

/** What the package's window says. It is somebody else's code: anything that does not look right is dropped here, and the API checks every value. */
function readMessage(data: unknown, token: string): { type: 'hello' } | { type: 'left' } | { type: 'save'; values: Value[]; finish: boolean; commit: boolean; phase: string } | null {
  if (typeof data !== 'object' || data === null) return null;
  const message = data as Record<string, unknown>;
  if (message.academiapathScorm !== 1 || message.token !== token) return null;
  if (message.type === 'hello' || message.type === 'left') return { type: message.type };
  if (message.type !== 'save' || !Array.isArray(message.values)) return null;
  const values = message.values.filter((item): item is Value => typeof item?.element === 'string' && typeof item.value === 'string').map(({ element, value }) => ({ element, value }));
  return { type: 'save', values, finish: message.finish === true, commit: message.commit === true, phase: message.phase === 'ended' ? 'ended' : 'running' };
}

/**
 * AP-SCORM-02: plays one part of a SCORM package. The package runs in a sandboxed frame without an origin, so it cannot
 * reach this page, the session or the API; it only posts messages. This page accepts them from that frame alone and with
 * its launch token, and sends them to the API with the student's session. The API decides what is kept.
 */
export function ScormPlayer({ courseId, activityId, title, launch, onClose }: { courseId: string; activityId: string; title: string; launch: ScormLaunch; onClose: () => void }) {
  const { t, locale } = useLocale();
  const p = t.scormPlayback.player;
  const { getCsrfToken, handleUnauthorized } = useSession();
  const records = launch.mode === 'normal';
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  /** What the package has now, for a page of it that asks again. */
  const elements = useRef<Record<string, string>>({ ...launch.elements });
  const phase = useRef('idle');
  const waiting = useRef(new Map<string, string>());
  const finishing = useRef(false);
  const stopped = useRef(false);
  const sending = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** Called when the package says it has finished leaving. */
  const left = useRef<(() => void) | null>(null);
  const [status, setStatus] = useState<Status>('ready');
  const [failure, setFailure] = useState<unknown>(null);
  const [closing, setClosing] = useState(false);
  /** The frame was emptied to close, but the last changes could not be saved yet. */
  const [emptied, setEmptied] = useState(false);

  /** The next request, taken from what waits to be saved. */
  const take = (): { values: Value[]; finish: boolean } => {
    const values: Value[] = [];
    let chars = 0;
    for (const [element, value] of waiting.current) {
      if (values.length && (values.length >= BATCH_VALUES || chars + value.length > BATCH_CHARS)) break;
      values.push({ element, value });
      chars += value.length;
      waiting.current.delete(element);
    }
    const finish = finishing.current && waiting.current.size === 0;
    if (finish) finishing.current = false;
    return { values, finish };
  };

  /** Saves everything that waits, one request after another. */
  const save = useCallback((): Promise<void> => {
    clearTimeout(timer.current);
    timer.current = undefined;
    sending.current ??= (async () => {
      while (!stopped.current && (waiting.current.size || finishing.current)) {
        const batch = take();
        setStatus('saving');
        try {
          await api.saveScormValues(courseId, activityId, launch.launchId, batch, await getCsrfToken());
          setStatus(batch.finish ? 'finished' : 'saved');
          setFailure(null);
        } catch (error) {
          if (isApiError(error) && error.status < 500 && error.status !== 429) {
            // Refused for good: another window took over, the session ended, or access was withdrawn.
            stopped.current = true;
            setFailure(error);
            if (error.status === 401) handleUnauthorized();
            return;
          }
          // Newer values win over the ones that could not be sent.
          waiting.current = new Map([...batch.values.map(({ element, value }) => [element, value] as const), ...waiting.current]);
          finishing.current ||= batch.finish;
          setStatus('retrying');
          timer.current = setTimeout(() => void save(), RETRY_AFTER_MS);
          return;
        }
      }
    })().finally(() => {
      sending.current = null;
    });
    return sending.current;
  }, [courseId, activityId, launch.launchId, getCsrfToken, handleUnauthorized]);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const content = frame.current?.contentWindow;
      if (!content || event.source !== content) return;
      const message = readMessage(event.data, launch.token);
      if (!message) return;
      if (message.type === 'hello') {
        // The frame has no origin that could be named here; the message goes to that one window.
        content.postMessage({ academiapathScorm: 1, type: 'state', token: launch.token, elements: elements.current, phase: phase.current, review: !records }, '*');
        return;
      }
      if (message.type === 'left') return left.current?.();
      if (!records) return;
      phase.current = message.phase;
      for (const { element, value } of message.values) {
        elements.current[element] = value;
        waiting.current.set(element, value);
      }
      finishing.current ||= message.finish;
      if (message.finish || message.commit) void save();
      else if (waiting.current.size && !timer.current) timer.current = setTimeout(() => void save(), SAVE_AFTER_MS);
    };
    /** The page goes away (another page, a closed tab): what waits is sent with a request that outlives it. */
    const leave = () => {
      if (stopped.current || (!waiting.current.size && !finishing.current)) return;
      const batch = take();
      const keepalive = JSON.stringify(batch).length < KEEPALIVE_CHARS;
      void getCsrfToken().then((csrf) => api.saveScormValues(courseId, activityId, launch.launchId, batch, csrf, keepalive)).catch(() => undefined);
    };
    const hidden = () => {
      if (document.visibilityState === 'hidden') void save();
    };
    window.addEventListener('message', receive);
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('message', receive);
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', hidden);
      clearTimeout(timer.current);
      timer.current = undefined;
      leave();
    };
  }, [courseId, activityId, launch, records, save, getCsrfToken]);

  useEffect(() => {
    dialog.current?.showModal();
    frame.current?.focus();
  }, []);

  const close = async () => {
    if (closing) return;
    if (!records || emptied || stopped.current) return onClose();
    setClosing(true);
    // Many packages report their time and end their session when their page is left. A sandboxed page can no longer say
    // anything once it is, so it is asked to do that first (apps/api/src/scorm/runtime-script.ts), and its frame emptied then.
    await new Promise<void>((resolve) => {
      left.current = resolve;
      setTimeout(resolve, LEAVE_MS);
      frame.current?.contentWindow?.postMessage({ academiapathScorm: 1, type: 'leave', token: launch.token }, '*');
    });
    if (frame.current) frame.current.src = 'about:blank';
    await save();
    if (!stopped.current && !waiting.current.size && !finishing.current) return onClose();
    setClosing(false);
    setEmptied(true);
  };

  const name = NAME_PREFIX + JSON.stringify({ token: launch.token, elements: launch.elements, phase: 'idle', review: !records });
  const message = failure
    ? `${p.notSaved} ${describeApiError(failure, locale)}`
    : launch.mode === 'browse'
      ? p.preview
      : launch.mode === 'review'
        ? p.review
        : { ready: p.ready, saving: p.saving, saved: p.saved, finished: p.finished, retrying: p.retrying }[status];
  const bad = failure !== null || status === 'retrying';
  return (
    <dialog
      ref={dialog}
      aria-label={p.label(title)}
      onCancel={(event) => {
        event.preventDefault();
        void close();
      }}
      className="m-auto h-[96dvh] max-h-none w-[97vw] max-w-none flex-col overflow-hidden rounded-xl bg-white p-0 shadow-xl backdrop:bg-slate-900/60 open:flex"
      data-scorm-player={launch.mode}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-slate-200 px-4 py-3">
        <div className="min-w-0">
          <p className="font-semibold break-words text-brand-600">{title}</p>
          <p role="status" className={`text-xs ${bad ? 'text-red-700' : 'text-slate-600'}`} data-scorm-save={failure ? 'failed' : status}>
            {message}
          </p>
        </div>
        <Button size="sm" onClick={() => void close()} disabled={closing}>
          {records && !emptied && !failure ? p.saveAndClose : p.close}
        </Button>
      </div>
      <iframe ref={frame} title={title} name={name} src={launch.contentUrl} sandbox={SANDBOX} referrerPolicy="no-referrer" className="min-h-0 w-full flex-1 border-0 bg-white" />
    </dialog>
  );
}
