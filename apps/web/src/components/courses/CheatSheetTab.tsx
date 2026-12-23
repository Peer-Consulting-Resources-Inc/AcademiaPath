'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { useStudyHref } from '@/components/study/chrome';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { CheatSheet } from '@/lib/api/types';

/**
 * AP-PROG-02 the cheat sheet: the key points and terms of the course's approved study packs, grouped by section. One
 * closed card per reader section, linked to it; Expand all and Collapse all open and close every card.
 */
export function CheatSheetTab({ courseId }: { courseId: string }) {
  const studyHref = useStudyHref();
  const { t } = useLocale();
  const h = t.courseHome;
  const { handleUnauthorized } = useSession();
  const [items, setItems] = useState<CheatSheet['items'] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setItems((await api.cheatSheet(courseId)).items);
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setFailed(true);
    }
  }, [courseId, handleUnauthorized]);
  useEffect(() => {
    void load();
  }, [load]);

  if (failed) {
    return (
      <Alert tone="error">
        {h.cheatError}{' '}
        <button type="button" className="font-medium underline" onClick={() => void load()}>
          {t.common.retry}
        </button>
      </Alert>
    );
  }
  if (!items) {
    return (
      <p role="status" className="text-sm text-slate-600">
        {h.cheatLoading}
      </p>
    );
  }
  if (!items.length) return <EmptyState titleAs="h2" title={h.tabs['cheat-sheet']} description={h.cheatEmpty} />;

  const keyOf = (activityId: string, sectionId: string) => `${activityId}/${sectionId}`;
  const toggle = (key: string, shown: boolean) =>
    setOpen((current) => {
      if (current.has(key) === shown) return current;
      const next = new Set(current);
      if (shown) next.add(key);
      else next.delete(key);
      return next;
    });
  return (
    <div className="space-y-6" data-testid="cheat-sheet">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="text-xl font-semibold tracking-tight text-brand-600">{h.tabs['cheat-sheet']}</h2>
          <p className="mt-1 text-sm text-slate-600">{h.cheatIntro}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" onClick={() => setOpen(new Set(items.flatMap((item) => item.cards.map((card) => keyOf(item.activityId, card.sectionId)))))}>
            {h.expandAll}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setOpen(new Set())}>
            {h.collapseAll}
          </Button>
        </div>
      </div>
      {items.map((item) => (
        <section key={item.activityId} aria-labelledby={`cheat-${item.activityId}`} className="space-y-3">
          <div>
            <h3 id={`cheat-${item.activityId}`} className="text-lg font-semibold break-words text-slate-900">
              {item.courseSectionTitle}
            </h3>
            <p className="text-sm break-words text-slate-500">{item.title}</p>
          </div>
          <ul className="space-y-2">
            {item.cards.map((card) => {
              const key = keyOf(item.activityId, card.sectionId);
              const title = card.title ?? card.moduleTitle;
              return (
                <li key={key}>
                  <details
                    open={open.has(key)}
                    onToggle={(event) => toggle(key, event.currentTarget.open)}
                    className="rounded-xl border border-slate-200 bg-white shadow-panel"
                    data-cheat-card={card.sectionId}
                  >
                    <summary className="cursor-pointer px-4 py-3">
                      <span lang={item.language} className="font-semibold break-words text-slate-900">
                        {title}
                      </span>
                      <span className="block text-xs text-slate-500">
                        {t.studyPacks.home.moduleNumber(card.moduleNumber)} · {h.counts(card.keyPoints.length, card.terms.length)}
                      </span>
                    </summary>
                    <div className="space-y-4 border-t border-slate-200 px-4 py-3">
                      {card.keyPoints.length ? (
                        <div>
                          <h4 className="text-sm font-semibold text-slate-800">{h.keyPoints}</h4>
                          <ul lang={item.language} className="mt-1 list-disc space-y-1 pl-5 text-slate-800">
                            {card.keyPoints.map((point) => (
                              <li key={point.id}>{point.text}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      {card.terms.length ? (
                        <div>
                          <h4 className="text-sm font-semibold text-slate-800">{h.keyTerms}</h4>
                          <dl lang={item.language} className="mt-1 space-y-2">
                            {card.terms.map((term) => (
                              <div key={term.id}>
                                <dt className="font-semibold break-words text-slate-900">{term.term}</dt>
                                <dd className="text-slate-700">{term.definition}</dd>
                              </div>
                            ))}
                          </dl>
                        </div>
                      ) : null}
                      <Link href={studyHref(courseId, item.activityId, 'read', `?section=${encodeURIComponent(card.sectionId)}`)} className="inline-block text-sm font-semibold text-brand-700 hover:underline">
                        {h.readSection}
                        <span className="sr-only">: {title}</span>
                      </Link>
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
