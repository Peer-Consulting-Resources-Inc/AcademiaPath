'use client';

import { useCallback, useEffect, useState } from 'react';
import { contentReviewChanged } from '@/components/content/useContentReview';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';

type Load = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; required: boolean };

/** AP-REBUILD-01: "Content review before students see it", off until an administrator turns it on (audited by the API). */
export function ContentReviewCard() {
  const { t, locale } = useLocale();
  const s = t.publishing.setting;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<Load>({ status: 'loading' });
  const { run, pending, result, clearResult } = useCsrfAction();
  const load = useCallback(async () => {
    try {
      setState({ status: 'ready', required: (await api.contentReview()).required });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error', error });
    }
  }, [handleUnauthorized]);
  useEffect(() => {
    void load();
  }, [load]);
  const toggle = async (required: boolean) => {
    clearResult();
    const data = await run((csrf) => api.setContentReview(required, csrf), (value) => (value.required ? s.turnedOn : s.turnedOff));
    if (!data) return;
    setState({ status: 'ready', required: data.required });
    contentReviewChanged(data.required);
  };
  return (
    <Card as="section" aria-labelledby="content-review-heading" className="space-y-4">
      <h2 id="content-review-heading" className="font-semibold text-brand-600">
        {s.heading}
      </h2>
      <p className="text-sm text-slate-700">{s.intro}</p>
      {state.status === 'loading' ? (
        <p role="status" className="text-sm text-slate-600">
          {s.loading}
        </p>
      ) : state.status === 'error' ? (
        <Alert tone="error">{describeApiError(state.error, locale)}</Alert>
      ) : (
        <div className="space-y-3" data-content-review={state.required ? 'on' : 'off'}>
          <p className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
            <span className="font-medium">{s.statusLabel}:</span>
            <Badge tone={state.required ? 'success' : 'neutral'}>{state.required ? s.on : s.off}</Badge>
          </p>
          <p className="text-sm text-slate-600">{state.required ? s.onText : s.offText}</p>
          <Button size="sm" variant="secondary" disabled={pending} onClick={() => void toggle(!state.required)}>
            {state.required ? s.turnOff : s.turnOn}
          </Button>
        </div>
      )}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
    </Card>
  );
}
