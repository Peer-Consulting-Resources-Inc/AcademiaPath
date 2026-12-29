'use client';

import { useId, useState, type ReactNode } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/cn';
import type { StudyPackVisual } from '@/lib/api/types';

type Render = (text: string, textKey: string) => ReactNode;
type Of<K extends StudyPackVisual['kind']> = Extract<StudyPackVisual, { kind: K }>;

/** The texts of a visual that key terms may appear in, with the keys `VisualBlock` renders them by. */
export function visualTexts(visual: StudyPackVisual): Array<[string, string]> {
  if (visual.kind === 'stepper') return visual.items.map((item, index) => [`${visual.id}:${index}`, item.text]);
  if (visual.kind === 'comparison') return visual.items.flatMap((item, index) => (item.text ? [[`${visual.id}:${index}`, item.text] as [string, string]] : []));
  return visual.paragraphs.map((text, index) => [`${visual.id}:${index}`, text]);
}

/**
 * AP-REBUILD-01 C1: a visual block of a section, derived by the API from the document's own structure: steps to tap
 * through, comparison cards, or an example. Every word is the document's; only the labels are the interface's.
 */
export function VisualBlock({ visual, language, renderText }: { visual: StudyPackVisual; language: 'en' | 'es'; renderText: Render }) {
  if (visual.kind === 'stepper') return <Stepper visual={visual} language={language} renderText={renderText} />;
  if (visual.kind === 'comparison') return <Comparison visual={visual} language={language} renderText={renderText} />;
  return <Example visual={visual} language={language} renderText={renderText} />;
}

function Stepper({ visual, language, renderText }: { visual: Of<'stepper'>; language: 'en' | 'es'; renderText: Render }) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  const id = useId();
  const [index, setIndex] = useState(0);
  const total = visual.items.length;
  return (
    <section aria-labelledby={`${id}-heading`} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-panel sm:p-7" data-testid="visual-stepper">
      <p className="eyebrow text-brand-700">{r.stepByStep}</p>
      <h2 id={`${id}-heading`} lang={visual.title ? language : undefined} className={visual.title ? 'mt-1.5 text-xl leading-snug font-semibold break-words text-brand-600' : 'sr-only'}>
        {visual.title ?? r.stepByStep}
      </h2>
      <ol className="mt-5 flex flex-wrap items-center gap-2">
        {visual.items.map((_, step) => (
          <li key={step}>
            <button
              type="button"
              onClick={() => setIndex(step)}
              aria-label={r.goToStep(step + 1)}
              aria-current={step === index ? 'step' : undefined}
              className={cn(
                'flex h-10 w-10 items-center justify-center rounded-full text-sm font-semibold tabular-nums transition-colors',
                step === index ? 'bg-brand-600 text-white' : step < index ? 'bg-brand-100 text-brand-800 hover:bg-brand-200' : 'border border-slate-300 bg-white text-slate-700 hover:border-brand-700 hover:text-brand-700',
              )}
            >
              {step + 1}
            </button>
          </li>
        ))}
      </ol>
      {/* Every step shares one grid cell, so the card keeps the height of its longest step. */}
      <div className="mt-5 grid" aria-live="polite">
        {visual.items.map((item, step) => (
          <div key={step} aria-hidden={step !== index} className={cn('col-start-1 row-start-1 space-y-2 rounded-xl bg-brand-50/70 p-4 sm:p-5', step !== index && 'invisible')} data-step={step === index ? 'current' : undefined}>
            <p className="text-sm font-semibold text-brand-700">{r.stepOf(step + 1, total)}</p>
            {item.title ? (
              <p lang={language} className="text-lg leading-snug font-semibold break-words text-slate-900">
                {item.title}
              </p>
            ) : null}
            <p lang={language} className="text-[1.0625rem] leading-relaxed break-words text-slate-800">
              {renderText(item.text, `${visual.id}:${step}`)}
            </p>
          </div>
        ))}
      </div>
      <div className="mt-4 flex justify-between gap-3">
        {/* Not `disabled` at either end: the button keeps the keyboard's focus. */}
        <Button variant="secondary" onClick={() => setIndex(Math.max(0, index - 1))} aria-disabled={index === 0} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50">
          <span aria-hidden="true">←</span> {r.previousStep}
        </Button>
        <Button variant="secondary" onClick={() => setIndex(Math.min(total - 1, index + 1))} aria-disabled={index === total - 1} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50">
          {r.nextStep} <span aria-hidden="true">→</span>
        </Button>
      </div>
    </section>
  );
}

function Comparison({ visual, language, renderText }: { visual: Of<'comparison'>; language: 'en' | 'es'; renderText: Render }) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  const id = useId();
  return (
    <section aria-labelledby={`${id}-heading`} data-testid="visual-comparison">
      <p className="eyebrow text-brand-700">{r.compare}</p>
      <h2 id={`${id}-heading`} lang={visual.title ? language : undefined} className={visual.title ? 'mt-1.5 text-xl leading-snug font-semibold break-words text-brand-600' : 'sr-only'}>
        {visual.title ?? r.compare}
      </h2>
      <ul lang={language} className="mt-4 grid gap-4 sm:grid-cols-2">
        {visual.items.map((item, index) => (
          <li key={index} className="rounded-2xl border border-t-4 border-slate-200 border-t-brand-600 bg-white p-5 shadow-panel">
            <h3 className="text-lg leading-snug font-semibold break-words text-slate-900">{item.title}</h3>
            {item.text ? <p className="mt-2 leading-relaxed break-words text-slate-800">{renderText(item.text, `${visual.id}:${index}`)}</p> : null}
            {item.facts.length ? (
              <dl className="mt-3 space-y-3">
                {item.facts.map((fact) => (
                  <div key={fact.label}>
                    <dt className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{fact.label}</dt>
                    <dd className="mt-0.5 break-words text-slate-800">{fact.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Example({ visual, language, renderText }: { visual: Of<'example'>; language: 'en' | 'es'; renderText: Render }) {
  const { t } = useLocale();
  const id = useId();
  return (
    <section aria-labelledby={`${id}-heading`} className="rounded-2xl border border-gold-200 bg-gold-100/50 p-5 sm:p-7" data-testid="visual-example">
      <h2 id={`${id}-heading`} className="eyebrow !text-gold-600">
        {t.studyPacks.reader.example}
      </h2>
      <div lang={language} className="mt-2 space-y-3">
        {visual.title ? <p className="text-lg leading-snug font-semibold break-words text-slate-900">{visual.title}</p> : null}
        {visual.paragraphs.map((text, index) => (
          <p key={index} className="text-[1.0625rem] leading-relaxed break-words text-slate-800">
            {renderText(text, `${visual.id}:${index}`)}
          </p>
        ))}
      </div>
    </section>
  );
}
