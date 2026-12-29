'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_TIME_ZONE, formatInZone } from '@/components/communications/communicationDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { PersonalAccountsCard } from '@/components/meetings/PersonalAccountsCard';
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
import type {
  EmailIntegration,
  EmailSender,
  EmailSenderProvider,
  GoogleMeetIntegration,
  GoogleMeetStatus,
  LiveClassPlatform,
  LivePlatform,
  MicrosoftTeamsCheck,
  MicrosoftTeamsIntegration,
} from '@/lib/api/types';
import { MeetRecordingOptions } from './MeetRecordingOptions';
import { RecordingsVisibilityCard } from './RecordingsVisibilityCard';
import { ScormSwitchCard } from './ScormSwitchCard';
import { TeamsMeetingOptions } from './TeamsMeetingOptions';

type Load = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; data: GoogleMeetIntegration };
type CallbackResult = keyof ReturnType<typeof useLocale>['t']['integrations']['meet']['results'];
const RESULTS: readonly CallbackResult[] = ['connected', 'denied', 'invalid_state', 'expired', 'failed', 'scopes_missing', 'not_configured', 'forbidden', 'signed_out'];
const STATUS_TONE: Record<GoogleMeetStatus, BadgeTone> = { not_configured: 'neutral', disconnected: 'neutral', connected: 'success', reconnect_needed: 'warning' };
const EMAIL_TONE: Record<EmailIntegration['status'], BadgeTone> = { not_granted: 'neutral', off: 'neutral', on: 'success' };
type TeamsResult = keyof ReturnType<typeof useLocale>['t']['integrations']['teams']['results'];
const TEAMS_RESULTS: readonly TeamsResult[] = ['connected', 'denied', 'invalid_state', 'expired', 'failed', 'scopes_missing', 'wrong_tenant', 'not_configured', 'forbidden', 'signed_out'];
const PLATFORMS: readonly LivePlatform[] = ['google_meet', 'microsoft_teams', 'zoom', 'other'];

/**
 * AP-MEET-02 Administration › Integrations: the Google Meet connection (one organizer account). Connecting sends the
 * administrator to Google's consent page; Google sends them back here with `?googleMeet=<result>`. Everything about
 * the account and its tokens is decided by the API; this page shows what the API says. AP-MAIL-01 adds the email
 * notifications card (sent from the same account once it granted gmail.send and an administrator turned email on).
 * AP-MEET-03 adds the live-class platform setting and the Microsoft Teams connection (`?microsoftTeams=<result>`).
 * AP-REBUILD-01 adds automatic recording and when students see the recordings.
 * AP-MEET-04 lists the accounts people connected for their own classes. AP-SCORM-02 adds the SCORM packages switch.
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
  const [emailVersion, setEmailVersion] = useState(0);
  const [platformVersion, setPlatformVersion] = useState(0);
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
      setEmailVersion((value) => value + 1);
      setPlatformVersion((value) => value + 1);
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
      <PlatformCard version={platformVersion} />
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
            onChanged={() => void load()}
          />
        )}
        {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
      </Card>
      <TeamsCard
        onChanged={() => {
          setPlatformVersion((value) => value + 1);
          setEmailVersion((value) => value + 1);
        }}
      />
      <RecordingsVisibilityCard />
      <PersonalAccountsCard />
      <EmailCard version={emailVersion} />
      <ScormSwitchCard />
    </div>
  );
}

type EmailLoad = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; data: EmailIntegration; sender: EmailSender };

/**
 * AP-MAIL-01: email notifications (status, switch, test email, waiting emails) from the connected Google account or,
 * AP-MAIL-02, the Microsoft 365 one: "Send from" offers the accounts connected with their send permission.
 */
function EmailCard({ version }: { version: number }) {
  const { t, locale } = useLocale();
  const e = t.integrations.email;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<EmailLoad>({ status: 'loading' });
  const [chosen, setChosen] = useState<EmailSenderProvider | null>(null);
  const { run, pending, result, clearResult } = useCsrfAction();

  const load = useCallback(async () => {
    try {
      const [data, sender] = await Promise.all([api.emailIntegration(), api.emailSender()]);
      setState({ status: 'ready', data, sender });
      setChosen(sender.sender);
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error', error });
    }
  }, [handleUnauthorized]);
  useEffect(() => {
    void load();
  }, [load, version]);

  const toggle = async (enabled: boolean) => {
    clearResult();
    const data = await run((csrf) => api.setEmailNotifications(enabled, csrf), (value) => (value.status === 'on' ? e.turnedOn : e.turnedOff));
    if (data) setState((current) => (current.status === 'ready' ? { ...current, data } : current));
  };
  const saveSender = async () => {
    if (!chosen) return;
    clearResult();
    const saved = await run((csrf) => api.setEmailSender(chosen, csrf), (value) => e.senderSaved(value.sender ?? chosen));
    if (saved) void load();
  };
  const test = async () => {
    clearResult();
    await run((csrf) => api.sendTestEmail(csrf), (value) => e.testSent(value.sentTo));
  };
  const sendWaiting = async () => {
    clearResult();
    const report = await run((csrf) => api.sendWaitingEmails(csrf), (value) => e.sendWaitingDone(value.sent, value.waiting));
    if (report) void load();
  };

  return (
    <Card as="section" aria-labelledby="email-heading" className="space-y-4" data-integration="email">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="email-heading" className="font-semibold text-brand-600">
          {e.heading}
        </h2>
        {state.status === 'ready' ? (
          <span data-email-status={state.data.status}>
            <Badge tone={EMAIL_TONE[state.data.status]}>
              <span className="sr-only">{e.statusLabel}: </span>
              {e.status[state.data.status]}
            </Badge>
          </span>
        ) : null}
      </div>
      <p className="text-sm text-slate-700">{e.intro}</p>
      {state.status === 'loading' ? (
        <p role="status" className="text-sm text-slate-600">
          {e.loading}
        </p>
      ) : state.status === 'error' ? (
        <Alert tone="error">{describeApiError(state.error, locale)}</Alert>
      ) : null}
      {state.status === 'ready' && state.sender.choices.length > 0 ? (
        <fieldset className="space-y-2" data-email-send-from>
          <legend className="text-sm font-medium text-slate-800">{e.sendFrom}</legend>
          <p className="text-xs text-slate-600">{e.sendFromHint}</p>
          <div className="space-y-1">
            {state.sender.choices.map((choice) => (
              <label key={choice.sender} className="flex items-center gap-2 text-sm text-slate-700">
                <input
                  type="radio"
                  name="email-sender"
                  value={choice.sender}
                  checked={chosen === choice.sender}
                  disabled={pending}
                  onChange={() => setChosen(choice.sender)}
                />
                <span>
                  {e.providers[choice.sender]} <span className="break-all text-slate-600">({choice.accountEmail})</span>
                </span>
              </label>
            ))}
          </div>
          {state.sender.choices.length > 1 || chosen !== state.sender.sender ? (
            <Button size="sm" variant="secondary" disabled={pending || !chosen || chosen === state.sender.sender} onClick={() => void saveSender()}>
              {e.saveSender}
            </Button>
          ) : null}
        </fieldset>
      ) : null}
      {state.status !== 'ready' ? null : state.data.status === 'not_granted' ? (
        <Alert tone="info">{e.notGranted}</Alert>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-slate-700">{state.data.status === 'on' ? e.on : e.off}</p>
          {state.data.senderEmail ? (
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
              <dt className="font-medium text-slate-800">{e.sender}</dt>
              <dd className="break-words text-slate-700" data-email-sender>
                {state.data.senderEmail}
              </dd>
            </dl>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={pending} onClick={() => void toggle(state.data.status !== 'on')}>
              {state.data.status === 'on' ? e.turnOff : e.turnOn}
            </Button>
            <Button size="sm" variant="secondary" disabled={pending} onClick={() => void test()}>
              {e.test}
            </Button>
          </div>
          {state.data.status === 'on' ? <p className="text-xs text-slate-600">{e.offNote}</p> : null}
          {state.data.status === 'on' || state.data.waiting > 0 || state.data.failed > 0 ? (
            <div className="space-y-2 border-t border-slate-200 pt-3 text-sm">
              <p className="text-slate-700" data-email-waiting={state.data.waiting}>
                {e.waiting(state.data.waiting)}
              </p>
              {state.data.failed > 0 ? (
                <p className="text-slate-700" data-email-failed={state.data.failed}>
                  {e.failed(state.data.failed)}
                </p>
              ) : null}
              {state.data.status === 'on' ? (
                <Button size="sm" variant="secondary" disabled={pending || state.data.waiting === 0} onClick={() => void sendWaiting()}>
                  {e.sendWaiting}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
    </Card>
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
  onChanged,
}: {
  data: GoogleMeetIntegration;
  pending: boolean;
  confirming: boolean;
  onConnect: () => void;
  onAskDisconnect: () => void;
  onKeep: () => void;
  onDisconnect: () => void;
  onChanged: () => void;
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
          <dd className="text-slate-700">{!data.autoRecording ? g.autoRecordingOff : data.recordAutomatically ? g.autoRecordingOn : g.autoRecordingSwitchedOff}</dd>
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
      {data.status !== 'not_configured' ? <MeetRecordingOptions initial={data.recordAutomatically} onSaved={onChanged} onReconnectNeeded={onChanged} /> : null}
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

type PlatformLoad = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; data: LiveClassPlatform };

/** AP-MEET-03: which platform new live classes use (a platform that needs a connection only once connected). */
function PlatformCard({ version }: { version: number }) {
  const { t, locale } = useLocale();
  const p = t.integrations.platform;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<PlatformLoad>({ status: 'loading' });
  const [chosen, setChosen] = useState<LivePlatform | null>(null);
  const { run, pending, result, clearResult } = useCsrfAction();
  const load = useCallback(async () => {
    try {
      const data = await api.liveClassPlatform();
      setState({ status: 'ready', data });
      setChosen(data.platform);
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setState({ status: 'error', error });
    }
  }, [handleUnauthorized]);
  useEffect(() => {
    void load();
  }, [load, version]);
  const save = async () => {
    if (!chosen) return;
    clearResult();
    const data = await run((csrf) => api.setLiveClassPlatform(chosen, csrf), () => p.saved);
    if (data) setState({ status: 'ready', data });
  };
  return (
    <Card as="section" aria-labelledby="live-platform-heading" className="space-y-4" data-integration="live-class-platform">
      <h2 id="live-platform-heading" className="font-semibold text-brand-600">
        {p.heading}
      </h2>
      <p className="text-sm text-slate-700">{p.intro}</p>
      {state.status === 'loading' ? (
        <p role="status" className="text-sm text-slate-600">
          {p.loading}
        </p>
      ) : state.status === 'error' ? (
        <Alert tone="error">{describeApiError(state.error, locale)}</Alert>
      ) : (
        <form
          className="space-y-3"
          data-live-platform-current={state.data.platform}
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset className="space-y-2" disabled={pending}>
            <legend className="text-sm font-medium text-slate-800">{p.legend}</legend>
            {PLATFORMS.map((platform) => {
              const available = state.data.choices.find((choice) => choice.platform === platform)?.available ?? false;
              const disabled = !available && state.data.platform !== platform;
              return (
                <label key={platform} className="flex items-start gap-2 text-sm text-slate-800" data-platform-option={platform}>
                  <input
                    type="radio"
                    name="live-platform"
                    className="mt-1"
                    value={platform}
                    checked={chosen === platform}
                    disabled={disabled}
                    aria-describedby={`live-platform-${platform}-hint`}
                    onChange={() => setChosen(platform)}
                  />
                  <span>
                    <span className="font-medium">{p.options[platform]}</span>
                    {state.data.platform === platform ? <span className="ml-2 text-xs text-slate-500">({p.current})</span> : null}
                    <span id={`live-platform-${platform}-hint`} className="block text-xs text-slate-600">
                      {p.hints[platform]} {disabled ? p.needsConnection : ''}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          <Button type="submit" size="sm" disabled={pending || chosen === state.data.platform}>
            {p.save}
          </Button>
        </form>
      )}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
    </Card>
  );
}

type TeamsLoad = { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; data: MicrosoftTeamsIntegration; platform: LivePlatform | null };

/** AP-MEET-03: the Microsoft Teams connection (one organizer account), as the Google Meet card. AP-MEET-06: its check and the meeting options. */
function TeamsCard({ onChanged }: { onChanged: () => void }) {
  const { t, locale } = useLocale();
  const g = t.integrations.teams;
  const { handleUnauthorized } = useSession();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [state, setState] = useState<TeamsLoad>({ status: 'loading' });
  const [confirming, setConfirming] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<MicrosoftTeamsCheck['result'] | null>(null);
  const { run, pending, result, clearResult } = useCsrfAction();
  const returned = params.get('microsoftTeams');
  const callback = TEAMS_RESULTS.find((value) => value === returned) ?? null;
  const load = useCallback(async () => {
    try {
      const [data, platform] = await Promise.all([api.microsoftTeamsIntegration(), api.liveClassPlatform().catch(() => null)]);
      setState({ status: 'ready', data, platform: platform?.platform ?? null });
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
    setChecked(null);
    const started = await run((csrf) => api.connectMicrosoftTeams(csrf));
    if (started) window.location.assign(started.authorizationUrl);
  };
  const refresh = () => {
    void load();
    onChanged();
  };
  const check = async () => {
    setChecking(true);
    setChecked(null);
    const answer = await run((csrf) => api.checkMicrosoftTeams(csrf));
    setChecking(false);
    if (!answer) return;
    setChecked(answer.result);
    if (answer.result !== 'reconnect_needed') return;
    if (callback) router.replace(pathname);
    refresh();
  };
  const disconnect = async () => {
    setChecked(null);
    const done = await run((csrf) => api.disconnectMicrosoftTeams(csrf), () => g.disconnectedDone);
    setConfirming(false);
    if (done) {
      if (callback) router.replace(pathname);
      void load();
      onChanged();
    }
  };
  const data = state.status === 'ready' ? state.data : null;
  const linked = data?.status === 'connected' || data?.status === 'reconnect_needed';
  return (
    <Card as="section" aria-labelledby="microsoft-teams-heading" className="space-y-4" data-integration="microsoft-teams">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="microsoft-teams-heading" className="font-semibold text-brand-600">
          {g.heading}
        </h2>
        {data ? (
          <span data-teams-status={data.status}>
            <Badge tone={STATUS_TONE[data.status]}>
              <span className="sr-only">{g.statusLabel}: </span>
              {g.status[data.status]}
            </Badge>
          </span>
        ) : null}
      </div>
      <p className="text-sm text-slate-700">{g.intro}</p>
      {callback ? (
        <div data-teams-result={callback}>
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
        <div className="space-y-4">
          {data!.status === 'not_configured' ? <Alert tone="info">{g.notConfigured}</Alert> : null}
          {data!.status === 'disconnected' ? <p className="text-sm text-slate-700">{g.disconnected}</p> : null}
          {data!.status === 'reconnect_needed' ? <Alert tone="error">{g.reconnectNeeded}</Alert> : null}
          {state.platform === 'microsoft_teams' && data!.status !== 'connected' ? <Alert tone="info">{g.notCurrentPlatform}</Alert> : null}
          {linked ? (
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
              <dt className="font-medium text-slate-800">{g.account}</dt>
              <dd className="break-words text-slate-700" data-teams-account>
                {data!.accountEmail}
              </dd>
              <dt className="font-medium text-slate-800">{g.connectedAt}</dt>
              <dd className="text-slate-700">{data!.connectedAt ? formatInZone(data!.connectedAt, DEFAULT_TIME_ZONE, locale) : ''}</dd>
              <dt className="font-medium text-slate-800">{g.recordings}</dt>
              <dd className="text-slate-700" data-teams-recordings-access>
                {!data!.recordings ? g.recordingsOff : data!.recordingFiles ? g.recordingsOn : g.recordingsNoFiles}
              </dd>
              {data!.tenantId ? (
                <>
                  <dt className="font-medium text-slate-800">{g.tenant}</dt>
                  <dd className="break-all text-slate-700">{data!.tenantId}</dd>
                </>
              ) : null}
            </dl>
          ) : null}
          {data!.status !== 'not_configured' ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={pending} onClick={() => void connect()}>
                {pending && !confirming && !checking ? g.connecting : linked ? g.reconnect : g.connect}
              </Button>
              {data!.status === 'connected' ? (
                <Button size="sm" variant="secondary" disabled={pending} onClick={() => void check()}>
                  {checking ? g.checking : g.check}
                </Button>
              ) : null}
              {linked && !confirming ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={pending}
                  onClick={() => {
                    clearResult();
                    setConfirming(true);
                  }}
                >
                  {g.disconnect}
                </Button>
              ) : null}
            </div>
          ) : null}
          {confirming ? (
            <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
              <p className="text-sm text-amber-900">{g.disconnectConfirm}</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={pending} onClick={() => void disconnect()}>
                  {g.disconnect}
                </Button>
                <Button size="sm" variant="secondary" disabled={pending} onClick={() => setConfirming(false)}>
                  {g.keep}
                </Button>
              </div>
            </div>
          ) : null}
          {checked && checked !== data!.status ? (
            <div data-teams-check={checked}>
              <Alert tone={checked === 'working' ? 'success' : 'error'}>{g.checkResults[checked]}</Alert>
            </div>
          ) : null}
          {data!.status !== 'not_configured' ? <TeamsMeetingOptions initial={data!.meetingOptions} onReconnectNeeded={refresh} /> : null}
          <div className="space-y-2 border-t border-slate-200 pt-3 text-xs text-slate-600">
            <p>{g.scopes}</p>
            <p className="font-medium text-slate-700">{g.redirectUris}</p>
            <ul className="space-y-1">
              {data!.redirectUris.map((uri) => (
                <li key={uri}>
                  <code className="break-all">{uri}</code>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
    </Card>
  );
}
