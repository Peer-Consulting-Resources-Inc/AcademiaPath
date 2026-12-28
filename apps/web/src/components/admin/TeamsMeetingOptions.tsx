'use client';

import { useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { SelectField } from '@/components/ui/Field';
import { api } from '@/lib/api/endpoints';
import type { MicrosoftTeamsMeetingOptions } from '@/lib/api/types';
import { MeetingOptionsApplied, useApplyMeetingOptions } from './MeetingOptionsApply';

const LOBBY = ['everyone', 'organization', 'organizer'] as const;
const PRESENTERS = ['organizer', 'everyone'] as const;

/**
 * AP-MEET-06, on the Microsoft Teams card: who skips the lobby, who can present and (AP-REBUILD-01) whether new Teams
 * meetings record by themselves, and applying the saved settings to the classes that have not started.
 */
export function TeamsMeetingOptions({ initial, onReconnectNeeded }: { initial: MicrosoftTeamsMeetingOptions; onReconnectNeeded: () => void }) {
  const { t } = useLocale();
  const o = t.integrations.teams.options;
  const [saved, setSaved] = useState(initial);
  const [chosen, setChosen] = useState(initial);
  const { run, pending, result, clearResult } = useCsrfAction();
  const { applied, applying, apply, clearApplied } = useApplyMeetingOptions(run, api.applyMicrosoftTeamsMeetingOptions, onReconnectNeeded);
  const unsaved = chosen.lobbyBypass !== saved.lobbyBypass || chosen.presenters !== saved.presenters || chosen.recordAutomatically !== saved.recordAutomatically;
  const choose = (change: Partial<MicrosoftTeamsMeetingOptions>) => {
    clearResult();
    setChosen({ ...chosen, ...change });
  };
  const save = async () => {
    clearApplied();
    const data = await run((csrf) => api.setMicrosoftTeamsMeetingOptions(chosen, csrf), () => o.saved);
    if (!data) return;
    setSaved(data);
    setChosen(data);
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
        data-teams-record={saved.recordAutomatically ? 'on' : 'off'}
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
        <label className="flex items-start gap-2 text-sm text-slate-800">
          <input
            id="teams-record"
            type="checkbox"
            className="mt-1"
            checked={chosen.recordAutomatically}
            disabled={pending}
            aria-describedby="teams-record-hint"
            onChange={(event) => choose({ recordAutomatically: event.target.checked })}
          />
          <span>
            <span className="font-medium">{o.record}</span>
            <span id="teams-record-hint" className="block text-xs text-slate-600">
              {o.recordHint}
            </span>
          </span>
        </label>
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
      <MeetingOptionsApplied kind="teams" applied={applied} words={o} />
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
    </section>
  );
}
