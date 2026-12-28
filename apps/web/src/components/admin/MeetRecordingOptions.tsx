'use client';

import { useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { api } from '@/lib/api/endpoints';
import { MeetingOptionsApplied, useApplyMeetingOptions } from './MeetingOptionsApply';

/** AP-REBUILD-01, on the Google Meet card: whether new meetings record by themselves, and giving that to upcoming classes. */
export function MeetRecordingOptions({ initial, onSaved, onReconnectNeeded }: { initial: boolean; onSaved: () => void; onReconnectNeeded: () => void }) {
  const { t } = useLocale();
  const o = t.integrations.meet.options;
  const [saved, setSaved] = useState(initial);
  const [chosen, setChosen] = useState(initial);
  const { run, pending, result, clearResult } = useCsrfAction();
  const { applied, applying, apply, clearApplied } = useApplyMeetingOptions(run, api.applyGoogleMeetMeetingOptions, onReconnectNeeded);
  const save = async () => {
    clearApplied();
    const data = await run((csrf) => api.setGoogleMeetMeetingOptions({ recordAutomatically: chosen }, csrf), () => o.saved);
    if (!data) return;
    setSaved(data.recordAutomatically);
    setChosen(data.recordAutomatically);
    onSaved();
  };
  return (
    <section aria-labelledby="meet-options-heading" className="space-y-3 border-t border-slate-200 pt-3">
      <h3 id="meet-options-heading" className="text-sm font-semibold text-slate-800">
        {o.heading}
      </h3>
      <form
        className="space-y-3"
        data-meet-record={saved ? 'on' : 'off'}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="flex items-start gap-2 text-sm text-slate-800">
          <input
            id="meet-record"
            type="checkbox"
            className="mt-1"
            checked={chosen}
            disabled={pending}
            aria-describedby="meet-record-hint"
            onChange={(event) => {
              clearResult();
              setChosen(event.target.checked);
            }}
          />
          <span>
            <span className="font-medium">{o.record}</span>
            <span id="meet-record-hint" className="block text-xs text-slate-600">
              {o.recordHint}
            </span>
          </span>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={pending || chosen === saved}>
            {o.save}
          </Button>
          <Button size="sm" variant="secondary" aria-describedby="meet-apply-hint" disabled={pending || chosen !== saved} onClick={() => void apply()}>
            {applying ? o.applying : o.apply}
          </Button>
        </div>
        <p id="meet-apply-hint" className="text-xs text-slate-600">
          {o.applyHint}
        </p>
      </form>
      <MeetingOptionsApplied kind="meet" applied={applied} words={o} />
      {result ? <Alert tone={result.tone}>{result.message}</Alert> : null}
    </section>
  );
}
