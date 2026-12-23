'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { ScormIntegration } from '@/lib/api/types';
import { formatDateTime } from '@/lib/i18n/messages';

type Load = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; data: ScormIntegration };

/** AP-SCORM-02: the administrators' switch for SCORM packages as activities (off until one turns it on; audited by the API). */
export function ScormSwitchCard() {
  const { t, locale } = useLocale();
  const s = t.scormPlayback.switch;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<Load>({ status: 'loading' });
  const { run, pending, result, clearResult } = useCsrfAction();
  const load = useCallback(async () => {
    try {
      setState({ status: 'ready', data: await api.scormIntegration() });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error', error });
    }
  }, [handleUnauthorized]);
  useEffect(() => {
    void load();
  }, [load]);
  const toggle = async (enabled: boolean) => {
    clearResult();
    const data = await run((csrf) => api.setScormIntegration(enabled, csrf), (value) => (value.enabled ? s.turnedOn : s.turnedOff));
    if (data) setState({ status: 'ready', data });
  };
  return (
    <Card as="section" aria-labelledby="scorm-switch-heading" className="space-y-4" data-integration="scorm">
      <h2 id="scorm-switch-heading" className="font-semibold text-brand-600">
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
        <div className="space-y-3" data-scorm-enabled={String(state.data.enabled)}>
          <p className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
            <span className="font-medium">{s.statusLabel}:</span>
            <Badge tone={state.data.enabled ? 'success' : 'neutral'}>{state.data.enabled ? s.on : s.off}</Badge>
            {state.data.updatedAt ? <span className="text-xs text-slate-500">{s.updatedAt(formatDateTime(state.data.updatedAt, locale))}</span> : null}
          </p>
          {state.data.enabled ? null : <p className="text-sm text-slate-600">{s.offNote}</p>}
          <Button size="sm" variant={state.data.enabled ? 'secondary' : 'primary'} disabled={pending} onClick={() => void toggle(!state.data.enabled)}>
            {state.data.enabled ? s.turnOff : s.turnOn}
          </Button>
        </div>
      )}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
    </Card>
  );
}
