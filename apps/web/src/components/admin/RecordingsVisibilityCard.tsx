'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { LiveClassRecordings } from '@/lib/api/types';

type Visibility = LiveClassRecordings['visibility'];
type Load = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; visibility: Visibility };
const CHOICES: readonly Visibility[] = ['automatic', 'after_publish'];

/** AP-REBUILD-01, on Administration › Integrations: whether students see the recordings of their classes at once or after staff publish them. */
export function RecordingsVisibilityCard() {
  const { t, locale } = useLocale();
  const r = t.integrations.recordings;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<Load>({ status: 'loading' });
  const [chosen, setChosen] = useState<Visibility>('automatic');
  const { run, pending, result, clearResult } = useCsrfAction();
  const load = useCallback(async () => {
    try {
      const { visibility } = await api.liveClassRecordings();
      setState({ status: 'ready', visibility });
      setChosen(visibility);
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error', error });
    }
  }, [handleUnauthorized]);
  useEffect(() => {
    void load();
  }, [load]);
  const save = async () => {
    const data = await run((csrf) => api.setLiveClassRecordings(chosen, csrf), () => r.saved);
    if (data) setState({ status: 'ready', visibility: data.visibility });
  };
  return (
    <Card as="section" aria-labelledby="class-recordings-heading" className="space-y-4" data-integration="class-recordings">
      <h2 id="class-recordings-heading" className="font-semibold text-brand-600">
        {r.heading}
      </h2>
      <p className="text-sm text-slate-700">{r.intro}</p>
      {state.status === 'loading' ? (
        <p role="status" className="text-sm text-slate-600">
          {r.loading}
        </p>
      ) : state.status === 'error' ? (
        <Alert tone="error">{describeApiError(state.error, locale)}</Alert>
      ) : (
        <form
          className="space-y-3"
          data-recordings-visibility={state.visibility}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset className="space-y-2" disabled={pending}>
            <legend className="text-sm font-medium text-slate-800">{r.legend}</legend>
            {CHOICES.map((choice) => (
              <label key={choice} className="flex items-start gap-2 text-sm text-slate-800">
                <input
                  type="radio"
                  name="recordings-visibility"
                  className="mt-1"
                  value={choice}
                  checked={chosen === choice}
                  aria-describedby={`recordings-${choice}-hint`}
                  onChange={() => {
                    clearResult();
                    setChosen(choice);
                  }}
                />
                <span>
                  <span className="font-medium">{r.options[choice]}</span>
                  {state.visibility === choice ? <span className="ml-2 text-xs text-slate-500">({r.current})</span> : null}
                  <span id={`recordings-${choice}-hint`} className="block text-xs text-slate-600">
                    {r.hints[choice]}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          <p className="text-xs text-slate-600">{r.note}</p>
          <Button type="submit" size="sm" disabled={pending || chosen === state.visibility}>
            {r.save}
          </Button>
        </form>
      )}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
    </Card>
  );
}
