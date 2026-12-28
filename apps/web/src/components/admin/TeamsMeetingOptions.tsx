'use client';

import { useState } from 'react';
import { formatInZone } from '@/components/communications/communicationDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { SelectField } from '@/components/ui/Field';
import { api } from '@/lib/api/endpoints';
import type { MicrosoftTeamsApplyResult, MicrosoftTeamsMeetingOptions } from '@/lib/api/types';

const LOBBY = ['everyone', 'organization', 'organizer'] as const;
const PRESENTERS = ['organizer', 'everyone'] as const;
type Applied = Pick<MicrosoftTeamsApplyResult, 'updated' | 'failed'> & { finished: boolean };

/**
 * AP-MEET-06, on the Microsoft Teams card: who skips the lobby and who can present in new Teams meetings, and applying the
 * saved settings to the classes that have not started (the API takes some per request, so the page asks until none are
 * left and shows how many are done).
 */
export function TeamsMeetingOptions({ initial, onReconnectNeeded }: { initial: MicrosoftTeamsMeetingOptions; onReconnectNeeded: () => void }) {
  const { t, locale } = useLocale();
  const o = t.integrations.teams.options;
  const [saved, setSaved] = useState(initial);
  const [chosen, setChosen] = useState(initial);
  const [applied, setApplied] = useState<Applied | null>(null);
  const [applying, setApplying] = useState(false);
  const { run, pending, result, clearResult } = useCsrfAction();
  const unsaved = chosen.lobbyBypass !== saved.lobbyBypass || chosen.presenters !== saved.presenters;
  const choose = (change: Partial<MicrosoftTeamsMeetingOptions>) => {
    clearResult();
    setChosen({ ...chosen, ...change });
  };
  const save = async () => {
    setApplied(null);
    const data = await run((csrf) => api.setMicrosoftTeamsMeetingOptions(chosen, csrf), () => o.saved);
    if (!data) return;
    setSaved(data);
    setChosen(data);
  };
  const apply = async () => {
    setApplying(true);
    setApplied(null);
    let failed: Applied['failed'] = [];
    await run(async (csrf) => {
      let updated = 0;
      let after: string | null = null;
      do {
        const part: MicrosoftTeamsApplyResult = await api.applyMicrosoftTeamsMeetingOptions(after, csrf);
        updated += part.updated;
        failed = [...failed, ...part.failed];
        after = part.next;
        setApplied({ updated, failed, finished: after === null });
      } while (after !== null);
      return true;
    });
    setApplying(false);
    if (failed.some((item) => item.reason === 'reconnect_needed')) onReconnectNeeded();
  };
  return (
    <section aria-labelledby="teams-options-heading" className="space-y-3 border-t border-slate-200 pt-3">
      <h3 id="teams-options-heading" className="text-sm font-semibold text-slate-800">
        {o.heading}
      </h3>
      <p className="text-sm text-slate-700">{o.intro}</p>
      <form
        className="space-y-3"
        data-teams-options={`${saved.lobbyBypass} ${saved.presenters}`}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            id="teams-lobby"
            label={o.lobby}
            hint={o.lobbyHints[chosen.lobbyBypass]}
            value={chosen.lobbyBypass}
            disabled={pending}
            options={LOBBY.map((value) => ({ value, label: o.lobbyOptions[value] }))}
            onChange={(event) => choose({ lobbyBypass: event.target.value as (typeof LOBBY)[number] })}
          />
          <SelectField
            id="teams-presenters"
            label={o.presenters}
            hint={o.presenterHints[chosen.presenters]}
            value={chosen.presenters}
            disabled={pending}
            options={PRESENTERS.map((value) => ({ value, label: o.presenterOptions[value] }))}
            onChange={(event) => choose({ presenters: event.target.value as (typeof PRESENTERS)[number] })}
          />
        </div>
        <p className="text-xs text-slate-600">{o.note}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={pending || !unsaved}>
            {o.save}
          </Button>
          <Button size="sm" variant="secondary" aria-describedby="teams-apply-hint" disabled={pending || unsaved} onClick={() => void apply()}>
            {applying ? o.applying : o.apply}
          </Button>
        </div>
        <p id="teams-apply-hint" className="text-xs text-slate-600">
          {o.applyHint}
        </p>
      </form>
      {applied ? (
        <div role="status" className="space-y-2 text-sm" data-teams-applied={applied.finished ? applied.updated : undefined}>
          <p className="font-medium text-slate-800">{applied.finished && !applied.updated && !applied.failed.length ? o.nothing : o.updated(applied.updated)}</p>
          {applied.failed.length ? (
            <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900" data-teams-apply-failed={applied.failed.length}>
              <p>{o.failed(applied.failed.length)}</p>
              <ul className="list-disc space-y-1 pl-5">
                {applied.failed.map((item) => (
                  <li key={item.eventId} className="break-words">
                    {item.title} · {item.course.code} · {formatInZone(item.startsAt, item.timeZone, locale)}: {o.reasons[item.reason]}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
    </section>
  );
}
