'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';

export const NOTE_MAX_CHARS = 5000;
const AUTOSAVE_DELAY_MS = 800;
type Status = 'idle' | 'saving' | 'saved' | 'error';

/**
 * AP-STUDY-02 private notes on one section: saved automatically a moment after typing stops, when the field loses focus,
 * and when the reader moves to another section. Only their author can read them (the API never returns anyone else's).
 */
export function SectionNotes({
  courseId,
  activityId,
  sectionId,
  sectionTitle,
  initial,
  onSaved,
}: {
  courseId: string;
  activityId: string;
  sectionId: string;
  sectionTitle: string;
  initial: string;
  onSaved: (sectionId: string, body: string) => void;
}) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  const { getCsrfToken, handleUnauthorized } = useSession();
  const id = useId();
  const [value, setValue] = useState(initial);
  const [status, setStatus] = useState<Status>('idle');
  const saved = useRef(initial);
  const latest = useRef(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const save = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const body = latest.current;
    if (body === saved.current) return;
    setStatus('saving');
    try {
      await api.saveStudyPackNote(courseId, activityId, sectionId, body, await getCsrfToken());
      saved.current = body;
      onSaved(sectionId, body);
      setStatus(latest.current === body ? 'saved' : 'idle');
    } catch (failure) {
      if (isApiError(failure, 401)) handleUnauthorized();
      setStatus('error');
    }
  }, [courseId, activityId, sectionId, getCsrfToken, handleUnauthorized, onSaved]);

  // Unsaved text is saved when the reader leaves the section (or the page).
  useEffect(
    () => () => {
      if (latest.current !== saved.current) void save();
    },
    [save],
  );

  return (
    <section aria-labelledby={`${id}-heading`} className="space-y-2 rounded-2xl bg-white p-4 shadow-panel ring-1 ring-slate-200" data-testid="section-notes">
      <h2 id={`${id}-heading`} className="text-base font-semibold text-slate-900">
        {r.notes}
      </h2>
      <p id={`${id}-hint`} className="text-xs text-slate-500">
        {r.notesHint}
      </p>
      <label htmlFor={`${id}-body`} className="sr-only">
        {r.notesFor(sectionTitle)}
      </label>
      <textarea
        id={`${id}-body`}
        value={value}
        maxLength={NOTE_MAX_CHARS}
        rows={8}
        aria-describedby={`${id}-hint ${id}-status`}
        onChange={(event) => {
          setValue(event.target.value);
          latest.current = event.target.value;
          setStatus('idle');
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => void save(), AUTOSAVE_DELAY_MS);
        }}
        onBlur={() => void save()}
        className="block w-full resize-y rounded-xl border border-slate-300 px-3 py-2 text-sm leading-relaxed text-slate-900"
      />
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <p id={`${id}-status`} role="status" className={status === 'error' ? 'text-red-700' : 'text-slate-500'}>
          {status === 'saving' ? r.saving : status === 'saved' ? r.saved : status === 'error' ? r.notSaved : ''}
          {status === 'error' ? (
            <button type="button" onClick={() => void save()} className="ml-2 font-medium text-brand-700 underline">
              {r.retry}
            </button>
          ) : null}
        </p>
        <p className="text-slate-500">{r.characters(value.length, NOTE_MAX_CHARS)}</p>
      </div>
    </section>
  );
}
