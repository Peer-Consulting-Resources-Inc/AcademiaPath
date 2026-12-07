'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_TIME_ZONE, formatInZone } from '@/components/communications/communicationDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError, useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { GoogleMeetIntegration, GoogleMeetStatus } from '@/lib/api/types';

type Load = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; data: GoogleMeetIntegration };
type CallbackResult = keyof ReturnType<typeof useLocale>['t']['integrations']['meet']['results'];
const RESULTS: readonly CallbackResult[] = ['connected', 'denied', 'invalid_state', 'expired', 'failed', 'scopes_missing', 'not_configured', 'forbidden', 'signed_out'];
const STATUS_TONE: Record<GoogleMeetStatus, BadgeTone> = { not_configured: 'neutral', disconnected: 'neutral', connected: 'success', reconnect_needed: 'warning' };

/**
 * AP-MEET-02 Administration › Integrations: the Google Meet connection (one organizer account). Connecting sends the
 * administrator to Google's consent page; Google sends them back here with `?googleMeet=<result>`. Everything about
 * the account and its tokens is decided by the API; this page shows what the API says.
 */
export function IntegrationsView() {
  return <RequireAuth role="administrator">{() => <Content />}</RequireAuth>;
}

function Content() {
  const { t, locale } = useLocale();
  const g = t.integrations.meet;
  const { handleUnauthorized } = useSession();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [state, setState] = useState<Load>({ status: 'loading' });
  const [confirming, setConfirming] = useState(false);
  const { run, pending, result, clearResult } = useCsrfAction();
  const returned = params.get('googleMeet');
  const callback = RESULTS.find((value) => value === returned) ?? null;

  const load = useCallback(async () => {
    try {
      setState({ status: 'ready', data: await api.googleMeetIntegration() });
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error', error });
    }
  }, [handleUnauthorized]);
  useEffect(() => {
    void load();
  }, [load]);

  const connect = async () => {
    clearResult();
    const started = await run((csrf) => api.connectGoogleMeet(csrf));
    if (started) window.location.assign(started.authorizationUrl);
  };
  const disconnect = async () => {
    const done = await run(
      (csrf) => api.disconnectGoogleMeet(csrf),
      (value) => (value.revokedAtGoogle ? g.disconnectedDone : g.disconnectedNotRevoked),
    );
    setConfirming(false);
    if (done) {
      if (callback) router.replace(pathname);
      void load();
    }
  };

  return (
    <div className="space-y-8">
      <PageHeader
        title={t.integrations.title}
        description={t.integrations.intro}
        breadcrumbLabel={t.common.breadcrumb}
        breadcrumbs={[{ label: t.nav.administration, href: '/admin' }, { label: t.integrations.title }]}
      />
      <Card as="section" aria-labelledby="google-meet-heading" className="space-y-4" data-integration="google-meet">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="google-meet-heading" className="font-semibold text-brand-600">
            {g.heading}
          </h2>
          {state.status === 'ready' ? (
            <span data-meet-status={state.data.status}>
              <Badge tone={STATUS_TONE[state.data.status]}>
                <span className="sr-only">{g.statusLabel}: </span>
                {g.status[state.data.status]}
              </Badge>
            </span>
          ) : null}
        </div>
        <p className="text-sm text-slate-700">{g.intro}</p>
        {callback ? (
          <div data-meet-result={callback}>
            <Alert tone={callback === 'connected' ? 'success' : 'error'}>{g.results[callback]}</Alert>
          </div>
        ) : null}
        {state.status === 'loading' ? (
          <p role="status" className="text-sm text-slate-600">
            {g.loading}
          </p>
        ) : state.status === 'error' ? (
          <Alert tone="error">{describeApiError(state.error, locale)}</Alert>
        ) : (
          <MeetDetails
            data={state.data}
            pending={pending}
            confirming={confirming}
            onConnect={() => void connect()}
            onAskDisconnect={() => {
              clearResult();
              setConfirming(true);
            }}
            onKeep={() => setConfirming(false)}
            onDisconnect={() => void disconnect()}
          />
        )}
        {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      </Card>
    </div>
  );
}

function MeetDetails({
  data,
  pending,
  confirming,
  onConnect,
  onAskDisconnect,
  onKeep,
  onDisconnect,
}: {
  data: GoogleMeetIntegration;
  pending: boolean;
  confirming: boolean;
  onConnect: () => void;
  onAskDisconnect: () => void;
  onKeep: () => void;
  onDisconnect: () => void;
}) {
  const { t, locale } = useLocale();
  const g = t.integrations.meet;
  const linked = data.status === 'connected' || data.status === 'reconnect_needed';
  return (
    <div className="space-y-4">
      {data.status === 'not_configured' ? <Alert tone="info">{g.notConfigured}</Alert> : null}
      {data.status === 'disconnected' ? <p className="text-sm text-slate-700">{g.disconnected}</p> : null}
      {data.status === 'reconnect_needed' ? <Alert tone="error">{g.reconnectNeeded}</Alert> : null}
      {linked ? (
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="font-medium text-slate-800">{g.account}</dt>
          <dd className="break-words text-slate-700" data-meet-account>
            {data.accountEmail}
          </dd>
          <dt className="font-medium text-slate-800">{g.connectedAt}</dt>
          <dd className="text-slate-700">{data.connectedAt ? formatInZone(data.connectedAt, DEFAULT_TIME_ZONE, locale) : ''}</dd>
          <dt className="font-medium text-slate-800">{g.autoRecording}</dt>
          <dd className="text-slate-700">{data.autoRecording ? g.autoRecordingOn : g.autoRecordingOff}</dd>
        </dl>
      ) : null}
      {data.accessType ? (
        <div className="space-y-1 text-sm">
          <p className="font-medium text-slate-800">{g.accessType}</p>
          <p className="text-slate-700" data-meet-access={data.accessType}>
            {g.accessTypes[data.accessType]}
          </p>
          <p className="text-xs text-slate-500">{g.accessTypeNote}</p>
        </div>
      ) : null}
      {data.status !== 'not_configured' ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={pending} onClick={onConnect}>
            {pending && !confirming ? g.connecting : linked ? g.reconnect : g.connect}
          </Button>
          {linked && !confirming ? (
            <Button size="sm" variant="secondary" disabled={pending} onClick={onAskDisconnect}>
              {g.disconnect}
            </Button>
          ) : null}
        </div>
      ) : null}
      {confirming ? (
        <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <p className="text-sm text-amber-900">{g.disconnectConfirm}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={pending} onClick={onDisconnect}>
              {g.disconnect}
            </Button>
            <Button size="sm" variant="secondary" disabled={pending} onClick={onKeep}>
              {g.keep}
            </Button>
          </div>
        </div>
      ) : null}
      <div className="space-y-2 border-t border-slate-200 pt-3 text-xs text-slate-600">
        <p>{g.drive}</p>
        <p>{g.scopes}</p>
        <p className="font-medium text-slate-700">{g.redirectUris}</p>
        <ul className="space-y-1">
          {data.redirectUris.map((uri) => (
            <li key={uri}>
              <code className="break-all">{uri}</code>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
