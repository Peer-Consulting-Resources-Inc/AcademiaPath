'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { NotificationPreference } from '@/lib/api/types';

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; items: NotificationPreference[] };

/**
 * /notifications/preferences (AP-NOTIF-01): the caller turns notification types on or off. In-app only today; the
 * API decides what each choice means and stores only the caller's own preferences.
 */
export function NotificationPreferencesView() {
  return <RequireAuth>{() => <Preferences />}</RequireAuth>;
}

function Preferences() {
  const { t, locale } = useLocale();
  const p = t.messaging.notifications.preferences;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<State>({ status: 'loading' });
  const { run, pending, result } = useCsrfAction();

  const load = useCallback(async () => {
    try {
      const data = await api.myNotificationPreferences();
      setState({ status: 'ready', items: data.preferences });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error', message: describeApiError(error, locale) });
    }
  }, [handleUnauthorized, locale]);
  useEffect(() => {
    void load();
  }, [load]);

  const toggle = (index: number, enabled: boolean) =>
    setState((current) => (current.status === 'ready' ? { ...current, items: current.items.map((item, i) => (i === index ? { ...item, enabled } : item)) } : current));

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (state.status !== 'ready') return;
    const saved = await run((csrf) => api.updateNotificationPreferences(state.items, csrf), () => p.saved);
    if (saved) setState({ status: 'ready', items: saved.preferences });
  };

  return (
    <div className="space-y-6">
      <PageHeader title={p.title} description={p.intro} />
      <Link href="/notifications" className="inline-block text-sm font-medium text-brand-700 hover:underline">
        {p.back}
      </Link>
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      <Card as="section" aria-label={p.title} className="space-y-4">
        {state.status === 'loading' ? (
          <p role="status" className="text-sm text-slate-600">
            {p.loading}
          </p>
        ) : state.status === 'error' ? (
          <Alert tone="error">{state.message}</Alert>
        ) : (
          <form onSubmit={(event) => void save(event)} className="space-y-4" data-notification-preferences>
            <fieldset disabled={pending} className="space-y-3">
              <legend className="text-sm font-semibold text-slate-800">{p.legend}</legend>
              {state.items.map((item, index) => (
                <label key={`${item.type}/${item.channel}`} className="flex items-start gap-2 text-sm text-slate-800">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={item.enabled}
                    onChange={(event) => toggle(index, event.target.checked)}
                    data-preference={item.type}
                    aria-describedby={item.type === 'deadline_reminder' ? 'deadline-reminder-note' : undefined}
                  />
                  <span>{p.types[item.type]}</span>
                </label>
              ))}
            </fieldset>
            <p id="deadline-reminder-note" className="text-xs text-slate-600">
              {p.reminderNote}
            </p>
            <Button type="submit" disabled={pending}>
              {p.save}
            </Button>
          </form>
        )}
      </Card>
    </div>
  );
}
