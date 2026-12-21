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

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; items: NotificationPreference[]; emailAvailable: boolean };
type Channel = NotificationPreference['channel'];

/**
 * /notifications/preferences (AP-NOTIF-01): the caller turns notification types on or off, in AcademiaPath and (AP-MAIL-01)
 * by email. While an administrator has not turned email on, the email column says so instead of offering choices (the
 * stored choices are kept). Deadline reminders are in-app only. The API decides what each choice means and stores only
 * the caller's own preferences.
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
      setState({ status: 'ready', items: data.preferences, emailAvailable: data.emailAvailable });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error', message: describeApiError(error, locale) });
    }
  }, [handleUnauthorized, locale]);
  useEffect(() => {
    void load();
  }, [load]);

  const toggle = (type: string, channel: Channel, enabled: boolean) =>
    setState((current) =>
      current.status === 'ready' ? { ...current, items: current.items.map((item) => (item.type === type && item.channel === channel ? { ...item, enabled } : item)) } : current,
    );

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (state.status !== 'ready') return;
    const saved = await run((csrf) => api.updateNotificationPreferences(state.items, csrf), () => p.saved);
    if (saved) setState({ status: 'ready', items: saved.preferences, emailAvailable: saved.emailAvailable });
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
              <PreferenceTable items={state.items} emailAvailable={state.emailAvailable} onToggle={toggle} />
            </fieldset>
            <p id="deadline-reminder-note" className="text-xs text-slate-600">
              {p.reminderNote}
            </p>
            {!state.emailAvailable ? (
              <p id="email-not-set-up-note" className="text-xs text-slate-600" data-email-unavailable>
                {p.emailNotSetUpNote}
              </p>
            ) : null}
            <Button type="submit" disabled={pending}>
              {p.save}
            </Button>
          </form>
        )}
      </Card>
    </div>
  );
}

/** One row per type: in AcademiaPath, and by email (or why not). */
function PreferenceTable({
  items,
  emailAvailable,
  onToggle,
}: {
  items: NotificationPreference[];
  emailAvailable: boolean;
  onToggle: (type: string, channel: Channel, enabled: boolean) => void;
}) {
  const { t } = useLocale();
  const p = t.messaging.notifications.preferences;
  const types = items.filter((item) => item.channel === 'in_app').map((item) => item.type);
  const find = (type: string, channel: Channel) => items.find((item) => item.type === type && item.channel === channel);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm text-slate-800">
        <thead>
          <tr className="border-b border-slate-200 text-xs text-slate-600">
            <th scope="col" className="py-2 pr-3 font-medium">
              {p.typeColumn}
            </th>
            <th scope="col" className="px-3 py-2 text-center font-medium">
              {p.inAppColumn}
            </th>
            <th scope="col" className="px-3 py-2 text-center font-medium" data-email-column={emailAvailable ? 'available' : 'unavailable'}>
              {p.emailColumn}
            </th>
          </tr>
        </thead>
        <tbody>
          {types.map((type, index) => {
            const inApp = find(type, 'in_app')!;
            const email = find(type, 'email');
            const label = p.types[type];
            return (
              <tr key={type} className="border-b border-slate-100 last:border-0">
                <th scope="row" className="py-2 pr-3 font-normal">
                  {label}
                </th>
                <td className="px-3 py-2 text-center">
                  <input
                    type="checkbox"
                    aria-label={label}
                    checked={inApp.enabled}
                    onChange={(event) => onToggle(type, 'in_app', event.target.checked)}
                    data-preference={type}
                    aria-describedby={type === 'deadline_reminder' ? 'deadline-reminder-note' : undefined}
                  />
                </td>
                {!emailAvailable ? (
                  index === 0 ? (
                    <td rowSpan={types.length} className="px-3 py-2 text-center align-middle text-xs text-slate-600" data-email-not-set-up>
                      {p.emailNotSetUp}
                    </td>
                  ) : null
                ) : email ? (
                  <td className="px-3 py-2 text-center">
                    <input
                      type="checkbox"
                      aria-label={`${p.emailColumn}: ${label}`}
                      checked={email.enabled}
                      onChange={(event) => onToggle(type, 'email', event.target.checked)}
                      data-email-preference={type}
                    />
                  </td>
                ) : (
                  <td className="px-3 py-2 text-center text-xs text-slate-600" data-email-preference-none={type}>
                    {p.inAppOnly}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
