'use client';

import { useId } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { Button } from '@/components/ui/Button';

export type AddChoice = 'module' | 'page' | 'material' | 'link' | 'quiz' | 'assignment' | 'scorm' | 'folder';

/** Moves the keyboard and the screen reader to the list that just opened. */
const focusOnMount = (node: HTMLHeadingElement | null) => node?.focus();

/** AP-REBUILD-01: everything a section can get, as large buttons that stay readable on a shared screen (not a menu). */
export function AddContentChoices({
  sectionTitle,
  choices,
  moduleHint,
  onChoose,
  onClose,
}: {
  sectionTitle: string;
  choices: AddChoice[];
  /** Replaces the module PDF's description when the section already has one. */
  moduleHint?: string;
  onChoose: (choice: AddChoice) => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const a = t.publishing.add;
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4" data-add-content>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4 id={headingId} ref={focusOnMount} tabIndex={-1} className="text-sm font-semibold text-slate-900 outline-none">
            {a.heading(sectionTitle)}
          </h4>
          <p className="text-sm text-slate-600">{a.choose}</p>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {a.close}
        </Button>
      </div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {choices.map((choice) => (
          <li key={choice} className={choice === 'module' ? 'sm:col-span-2' : undefined}>
            <button
              type="button"
              data-add-choice={choice}
              onClick={() => onChoose(choice)}
              className={`flex h-full w-full flex-col items-start rounded-lg border px-4 py-3 text-left transition-colors ${
                choice === 'module' ? 'border-brand-600 bg-brand-600 text-white hover:bg-brand-700' : 'border-slate-300 bg-white text-slate-900 hover:border-brand-700 hover:bg-brand-50'
              }`}
            >
              <span className="text-sm font-semibold">{a.choices[choice]}</span>
              <span className={`mt-0.5 text-xs ${choice === 'module' ? 'text-white/90' : 'text-slate-600'}`}>{choice === 'module' && moduleHint ? moduleHint : a.hints[choice]}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
