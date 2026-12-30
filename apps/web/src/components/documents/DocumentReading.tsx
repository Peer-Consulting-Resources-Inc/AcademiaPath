'use client';

import { useLocale } from '@/components/i18n/LocaleProvider';
import { describeApiError } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import type { DocumentReading, DocumentReadingQuality } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { pageRanges } from '@/lib/pageRanges';

/** The bar of an upload or a reading; `percent` null while there is no figure to show yet. */
export function WorkBar({ label, percent }: { label: string; percent: number | null }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} className="h-2.5 overflow-hidden rounded-full bg-parchment ring-1 ring-slate-200/70 ring-inset">
      <div className={cn('h-full rounded-full bg-brand-600', percent === null && 'animate-pulse motion-reduce:animate-none')} style={{ width: `${percent ?? 100}%` }} />
    </div>
  );
}

/** How far the reading of a module PDF is (AP-REBUILD-01B). */
export function ReadingProgress({ reading, error, drive, onResume }: { reading: DocumentReading; error: unknown; drive: boolean; onResume: () => void }) {
  const { t, locale } = useLocale();
  const r = t.publishing.reading;
  return (
    <div className="space-y-2" data-document-reading>
      <WorkBar label={r.progressLabel} percent={reading.pageCount ? Math.round((100 * reading.pagesRead) / reading.pageCount) : null} />
      <p className="text-sm font-medium text-slate-800">{r.progress(reading.pagesRead, reading.pageCount)}</p>
      {error ? (
        <Alert tone="error">
          {r.stopped} {describeApiError(error, locale)}{' '}
          <Button size="sm" variant="secondary" className="ml-2" onClick={onResume}>
            {r.resume}
          </Button>
        </Alert>
      ) : (
        <p className="text-xs text-slate-600" role="status">
          {drive ? r.keepOpen : r.byTeam}
        </p>
      )}
    </div>
  );
}

const TONES: Record<DocumentReadingQuality['verdict'], BadgeTone> = { good: 'success', needs_attention: 'warning', not_usable: 'danger' };

/**
 * How well a module PDF could be read, for staff (AP-REBUILD-01B): the verdict and what to do in plain words, and the
 * figures with the pages concerned behind "Quality report".
 */
export function ReadingQuality({ quality }: { quality: DocumentReadingQuality }) {
  const { t, locale } = useLocale();
  const r = t.publishing.reading;
  const percent = (value: number) => (value / 100).toLocaleString(locale === 'es' ? 'es-PE' : 'en-US', { style: 'percent', maximumFractionDigits: value > 0 && value < 1 ? 1 : 0 });
  const { verdict, reasons, pages, ocr, leftOut } = quality;
  const facts: Array<[string, string]> = [
    [r.facts.readable, `${r.readable(percent(pages.readablePercent), pages.read, pages.total - pages.blank)}${pages.blank ? ` · ${r.blank(pages.blank)}` : ''}`],
    [r.facts.ocr, ocr.pages.length ? r.ocrPages(ocr.pages.length, pageRanges(ocr.pages), ocr.confidence === null ? null : percent(ocr.confidence)) : r.none],
    [r.facts.garbled, percent(quality.garbledPercent)],
    [r.facts.headings, String(quality.headings)],
    [r.facts.tables, String(quality.tables)],
  ];
  const groups = (Object.keys(r.leftOutReasons) as Array<keyof typeof r.leftOutReasons>)
    .map((reason) => ({ reason, entries: leftOut.filter((entry) => entry.reason === reason) }))
    .filter((group) => group.entries.length);
  const pagesOf = (entries: typeof leftOut) =>
    entries.some((entry) => entry.confidence !== null)
      ? entries.map((entry) => (entry.confidence === null ? String(entry.page) : r.pageConfidence(entry.page, percent(entry.confidence)))).join(', ')
      : pageRanges(entries.map((entry) => entry.page));
  return (
    <div className="space-y-2 text-sm text-slate-700" data-reading-quality={verdict}>
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-slate-900">{r.heading}</span>
        <Badge tone={TONES[verdict]}>{r.verdicts[verdict]}</Badge>
      </p>
      {verdict === 'good' ? <p>{r.summary.good}</p> : null}
      {verdict !== 'good' ? (
        <div>
          <p>{r.summary[verdict]}</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {reasons.map((reason) => (
              <li key={reason}>{r.reasons[reason]}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <details>
        <summary className="cursor-pointer font-medium text-brand-700">{r.details}</summary>
        <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
          {facts.map(([label, value]) => (
            <div key={label} className="sm:contents">
              <dt className="text-slate-600">{label}</dt>
              <dd className="font-medium break-words text-slate-900">{value}</dd>
            </div>
          ))}
        </dl>
        {groups.length ? (
          <div className="mt-2" data-left-out>
            <p className="font-medium text-slate-900">{r.leftOut}</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 break-words">
              {groups.map(({ reason, entries }) => (
                <li key={reason}>{r.leftOutLine(entries.length, pagesOf(entries), r.leftOutReasons[reason])}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </details>
    </div>
  );
}
