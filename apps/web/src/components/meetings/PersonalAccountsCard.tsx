'use client';

import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_TIME_ZONE, formatInZone } from '@/components/communications/communicationDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { MeetingAccountListItem } from '@/lib/api/types';
import { HostedClasses } from './HostedClasses';

type State = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; items: MeetingAccountListItem[] };

/** AP-MEET-04, Administration › Integrations: the accounts people connected for their own classes, with Revoke. */
export function PersonalAccountsCard() {
  const { t, locale } = useLocale();
  const a = t.meetingAccount;
  const m = a.admin;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [revoking, setRevoking] = useState<string | null>(null);
  const { run, pending, result, clearResult } = useCsrfAction();
  const load = useCallback(async () => {
    try {
      setState({ status: 'ready', items: (await api.meetingAccounts()).items });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error', error });
    }
  }, [handleUnauthorized]);
  useEffect(() => {
    void load();
  }, [load]);
  const revoke = async (id: string) => {
    await run((csrf) => api.revokeMeetingAccount(id, csrf), (value) => m.revoked(value.linkOnlyClasses));
    setRevoking(null);
    void load();
  };
  const chosen = state.status === 'ready' ? (state.items.find((item) => item.id === revoking) ?? null) : null;
  return (
    <Card as="section" aria-labelledby="personal-accounts-heading" className="space-y-4" data-integration="personal-meeting-accounts">
      <h2 id="personal-accounts-heading" className="font-semibold text-brand-600">
        {m.heading}
      </h2>
      <p className="text-sm text-slate-700">{m.intro}</p>
      {state.status === 'loading' ? (
        <p role="status" className="text-sm text-slate-600">
          {m.loading}
        </p>
      ) : state.status === 'error' ? (
        <Alert tone="error">{describeApiError(state.error, locale)}</Alert>
      ) : state.items.length === 0 ? (
        <p className="text-sm text-slate-700" data-personal-accounts="0">
          {m.empty}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-slate-800" data-personal-accounts={state.items.length}>
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-600">
                {[m.person, m.platform, m.account, m.connectedAt, m.action].map((label) => (
                  <th key={label} scope="col" className="py-2 pr-3 font-medium">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {state.items.map((item) => (
                <tr key={item.id} className="border-b border-slate-100 align-top last:border-0" data-personal-account={item.accountEmail}>
                  <th scope="row" className="py-2 pr-3 font-normal">
                    {item.person.name}
                    <span className="block text-xs break-all text-slate-600">{item.person.email}</span>
                  </th>
                  <td className="py-2 pr-3">{m.platforms[item.platform]}</td>
                  <td className="py-2 pr-3 break-all">
                    {item.accountEmail}
                    {item.status === 'reconnect_needed' ? (
                      <span className="block">
                        <Badge tone="warning">{a.status.reconnect_needed}</Badge>
                      </span>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3">{formatInZone(item.connectedAt, DEFAULT_TIME_ZONE, locale)}</td>
                  <td className="py-2 pr-3">
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={m.revokeFor(item.person.name)}
                      disabled={pending || revoking === item.id}
                      onClick={() => {
                        clearResult();
                        setRevoking(item.id);
                      }}
                    >
                      {m.revoke}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {chosen ? (
        <div role="group" aria-label={m.confirm(chosen.person.name, chosen.accountEmail)} className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-personal-account-confirm>
          <p className="font-medium break-words">{m.confirm(chosen.person.name, chosen.accountEmail)}</p>
          <p>{a.effect}</p>
          <p>{a.affected(chosen.upcomingCount)}</p>
          {chosen.upcomingCount > 0 ? <HostedClasses count={chosen.upcomingCount} classes={chosen.upcomingClasses} /> : null}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={pending} onClick={() => void revoke(chosen.id)}>
              {m.revoke}
            </Button>
            <Button size="sm" variant="secondary" disabled={pending} onClick={() => setRevoking(null)}>
              {m.keep}
            </Button>
          </div>
        </div>
      ) : null}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
    </Card>
  );
}
