'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_TIME_ZONE, formatInZone } from '@/components/communications/communicationDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { MeetingAccount, MeetingAccountPlatform, MyMeetingAccount } from '@/lib/api/types';
import { HostedClasses } from './HostedClasses';

type State = { status: 'loading' } | { status: 'forbidden' } | { status: 'error'; error: unknown } | { status: 'ready'; data: MyMeetingAccount };
type Result = keyof ReturnType<typeof useLocale>['t']['meetingAccount']['results'];
const RESULTS: readonly Result[] = ['connected', 'denied', 'invalid_state', 'expired', 'failed', 'scopes_missing', 'wrong_tenant', 'other_account', 'not_configured', 'forbidden', 'signed_out'];
const takesAccounts = (platform: MyMeetingAccount['platform']): platform is MeetingAccountPlatform => platform === 'google_meet' || platform === 'microsoft_teams';

/**
 * /meeting-account (AP-MEET-04): the caller's own Google or Microsoft account for the classes they create. Connecting
 * opens the provider's sign-in page, which sends the browser back here with `?googleMeet=` or `?microsoftTeams=<result>`.
 * Disconnecting first lists the upcoming classes that will keep only their link. The API decides who may connect.
 */
export function MeetingAccountView() {
  return <RequireAuth>{() => <Content />}</RequireAuth>;
}

function Content() {
  const { t, locale } = useLocale();
  const a = t.meetingAccount;
  const { handleUnauthorized } = useSession();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [confirming, setConfirming] = useState<MeetingAccountPlatform | null>(null);
  const { run, pending, result, clearResult } = useCsrfAction();
  const returned = params.get('googleMeet') ?? params.get('microsoftTeams');
  const returnedFrom: MeetingAccountPlatform = params.has('googleMeet') ? 'google_meet' : 'microsoft_teams';
  const callback = RESULTS.find((value) => value === returned) ?? null;

  const load = useCallback(async () => {
    try {
      setState({ status: 'ready', data: await api.myMeetingAccount() });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState(isApiError(error, 403) ? { status: 'forbidden' } : { status: 'error', error });
    }
  }, [handleUnauthorized]);
  useEffect(() => {
    void load();
  }, [load]);

  const connect = async () => {
    clearResult();
    const started = await run((csrf) => api.connectMyMeetingAccount(csrf));
    if (started) window.location.assign(started.authorizationUrl);
  };
  const disconnect = async (platform: MeetingAccountPlatform) => {
    const done = await run((csrf) => api.disconnectMyMeetingAccount(platform, csrf), (value) => a.disconnected(value.linkOnlyClasses));
    setConfirming(null);
    if (callback) router.replace(pathname);
    if (done) void load();
  };

  const data = state.status === 'ready' ? state.data : null;
  const current = data && takesAccounts(data.platform) ? data.platform : null;
  const cards = data ? [...(current ? [current] : []), ...data.accounts.map((account) => account.platform).filter((platform) => platform !== current)] : [];
  return (
    <div className="space-y-6">
      <PageHeader title={a.title} description={a.intro} />
      {callback ? (
        <div data-meeting-account-result={callback}>
          <Alert tone={callback === 'connected' ? 'success' : 'error'}>{a.results[callback](returnedFrom)}</Alert>
        </div>
      ) : null}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      {state.status === 'loading' ? (
        <p role="status" className="text-sm text-slate-600">
          {a.loading}
        </p>
      ) : state.status === 'forbidden' ? (
        <Alert tone="info">{a.forbidden}</Alert>
      ) : state.status === 'error' ? (
        <Alert tone="error">{describeApiError(state.error, locale)}</Alert>
      ) : null}
      {data && !current ? <Alert tone="info">{a.noAccountPlatform}</Alert> : null}
      {cards.map((platform) => (
        <AccountCard
          key={platform}
          platform={platform}
          current={platform === current}
          canConnect={data!.canConnect}
          account={data!.accounts.find((account) => account.platform === platform) ?? null}
          pending={pending}
          confirming={confirming === platform}
          onConnect={() => void connect()}
          onConfirm={(open) => {
            clearResult();
            setConfirming(open ? platform : null);
          }}
          onDisconnect={() => void disconnect(platform)}
        />
      ))}
    </div>
  );
}

function AccountCard({
  platform,
  current,
  canConnect,
  account,
  pending,
  confirming,
  onConnect,
  onConfirm,
  onDisconnect,
}: {
  platform: MeetingAccountPlatform;
  current: boolean;
  canConnect: boolean;
  account: MeetingAccount | null;
  pending: boolean;
  confirming: boolean;
  onConnect: () => void;
  onConfirm: (open: boolean) => void;
  onDisconnect: () => void;
}) {
  const { t, locale } = useLocale();
  const a = t.meetingAccount;
  const headingId = `meeting-account-${platform}`;
  const connectable = current && canConnect;
  return (
    <Card as="section" aria-labelledby={headingId} className="space-y-4" data-meeting-account={platform}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={headingId} className="font-semibold text-brand-600">
          {a.heading[platform]}
        </h2>
        <span data-meeting-account-status={account?.status ?? 'none'}>
          <Badge tone={!account ? 'neutral' : account.status === 'connected' ? 'success' : 'warning'}>
            <span className="sr-only">{a.statusLabel}: </span>
            {account ? a.status[account.status] : a.notConnected}
          </Badge>
        </span>
      </div>
      {!current ? <p className="text-sm text-slate-700">{a.otherPlatform}</p> : null}
      {current && !canConnect ? <Alert tone="info">{a.notConfigured(platform)}</Alert> : null}
      {!account && canConnect ? <p className="text-sm text-slate-700">{a.none}</p> : null}
      {account?.status === 'reconnect_needed' ? <Alert tone="error">{a.reconnectNeeded(platform)}</Alert> : null}
      {account ? (
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="font-medium text-slate-800">{a.account}</dt>
          <dd className="break-words text-slate-700" data-meeting-account-email>
            {account.accountEmail}
          </dd>
          <dt className="font-medium text-slate-800">{a.connectedAt}</dt>
          <dd className="text-slate-700">{formatInZone(account.connectedAt, DEFAULT_TIME_ZONE, locale)}</dd>
          <dt className="font-medium text-slate-800">{a.recordings}</dt>
          <dd className="text-slate-700">{account.recordings ? a.recordingsOn : a.recordingsOff}</dd>
          <dt className="font-medium text-slate-800">{a.upcoming}</dt>
          <dd className="text-slate-700">{account.upcomingCount}</dd>
        </dl>
      ) : null}
      {connectable ? (
        <div className="space-y-1 text-xs text-slate-600">
          <p>{a.permissions}</p>
          {platform === 'microsoft_teams' ? <p>{a.tenantOnly}</p> : null}
        </div>
      ) : null}
      {(connectable || account) && !confirming ? (
        <div className="flex flex-wrap gap-2">
          {connectable ? (
            <Button size="sm" variant={account?.status === 'connected' ? 'secondary' : 'primary'} disabled={pending} onClick={onConnect}>
              {pending ? a.connecting : account ? a.reconnect : a.connect[platform]}
            </Button>
          ) : null}
          {account ? (
            <Button size="sm" variant="secondary" disabled={pending} onClick={() => onConfirm(true)}>
              {a.disconnect}
            </Button>
          ) : null}
        </div>
      ) : null}
      {account && confirming ? (
        <div role="group" aria-label={a.confirm} className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" data-meeting-account-confirm>
          <p className="font-medium">{a.confirm}</p>
          <p>{a.effect}</p>
          <p>{a.affected(account.upcomingCount)}</p>
          {account.upcomingCount > 0 ? <HostedClasses count={account.upcomingCount} classes={account.upcomingClasses} /> : null}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={pending} onClick={onDisconnect}>
              {a.disconnect}
            </Button>
            <Button size="sm" variant="secondary" disabled={pending} onClick={() => onConfirm(false)}>
              {a.keep}
            </Button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
