'use client';

import { useEffect, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { OPTION_LETTERS } from '@/components/study/shared';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { StudyPackInsights as Insights } from '@/lib/api/types';

type State = { status: 'loading' } | { status: 'hidden' } | { status: 'unavailable' } | { status: 'error' } | { status: 'ready'; data: Insights };

/**
 * AP-STUDY-04 the course team's insights per module of the approved study pack: students who started and mastered each
 * module, the average best practice score, and the five most-missed questions with how often each option was chosen.
 * Aggregates only, never a name. Teaching staff and administrators; the API refuses anyone else (then nothing shows).
 */
export function StudyPackInsights({ courseId, activityId }: { courseId: string; activityId: string }) {
  const { t, locale } = useLocale();
  const i = t.studyPacks.insights;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<State>({ status: 'loading' });
  useEffect(() => {
    let active = true;
    api.getStudyPackInsights(courseId, activityId).then(
      (data) => active && setState({ status: 'ready', data }),
      (failure: unknown) => {
        if (isApiError(failure, 401)) handleUnauthorized();
        if (!active) return;
        if (isApiError(failure, 403)) setState({ status: 'hidden' });
        else if (isApiError(failure, 404)) setState({ status: 'unavailable' });
        else setState({ status: 'error' });
      },
    );
    return () => {
      active = false;
    };
  }, [courseId, activityId, handleUnauthorized]);

  if (state.status === 'loading' || state.status === 'hidden') return null;
  const number = (value: number) => value.toLocaleString(locale === 'es' ? 'es-PE' : 'en-US');
  return (
    <Card as="section" aria-labelledby="study-pack-insights-heading" className="space-y-4" data-testid="study-pack-insights">
      <div className="space-y-1">
        <h2 id="study-pack-insights-heading" className="text-lg font-semibold text-brand-600">
          {i.heading}
        </h2>
        <p className="text-sm text-slate-600">{i.intro}</p>
      </div>
      {state.status === 'unavailable' ? (
        <p className="text-sm text-slate-600">{i.unavailable}</p>
      ) : state.status === 'error' ? (
        <p className="text-sm text-red-700">{i.loadError}</p>
      ) : (
        <>
          <p className="text-sm font-medium text-slate-800">{i.students(state.data.studentCount)}</p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[34rem] text-left text-sm">
              <thead className="text-xs tracking-wide text-slate-500 uppercase">
                <tr>
                  <th scope="col" className="py-2 pr-3 font-semibold">
                    {i.module}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">
                    {i.started}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">
                    {i.mastered}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-semibold">
                    {i.practiced}
                  </th>
                  <th scope="col" className="py-2 pl-3 text-right font-semibold">
                    {i.averageBest}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {state.data.modules.map((module) => (
                  <tr key={module.moduleId} data-insight-module={module.moduleId}>
                    <th scope="row" className="py-2 pr-3 font-medium text-slate-900">
                      <span lang={state.data.language}>{module.title}</span>
                    </th>
                    <td className="px-3 py-2 text-right tabular-nums">{number(module.started)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{number(module.mastered)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{number(module.practiced)}</td>
                    <td className="py-2 pl-3 text-right tabular-nums">
                      {module.averageBestPracticePercent === null ? <span className="text-slate-500">{i.noScore}</span> : t.studyPacks.percent(module.averageBestPracticePercent)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {state.data.modules.map((module) => (
            <details key={module.moduleId} className="rounded-lg border border-slate-200 p-3" data-insight-missed={module.moduleId}>
              <summary className="cursor-pointer text-sm font-medium text-slate-800">
                {i.mostMissed} · <span lang={state.data.language}>{module.title}</span>
              </summary>
              {module.mostMissed.length === 0 ? (
                <p className="mt-2 text-sm text-slate-600">{i.noneMissed}</p>
              ) : (
                <ol className="mt-3 space-y-4">
                  {module.mostMissed.map((missed) => (
                    <li key={missed.questionId} className="space-y-2">
                      <p className="text-xs text-slate-500">{t.studyPacks.questionFrames[missed.kind]}</p>
                      <p lang={state.data.language} className="font-medium break-words text-slate-900">
                        {missed.prompt}
                      </p>
                      <p className="text-xs font-semibold text-amber-800">{i.wrong(missed.wrong, missed.answered)}</p>
                      <ul className="space-y-1.5">
                        {missed.options.map((option, index) => {
                          const share = missed.answered ? Math.round(((missed.optionCounts[index] ?? 0) / missed.answered) * 100) : 0;
                          return (
                            <li key={index} className="space-y-1 text-sm">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold">{OPTION_LETTERS[index]}.</span>
                                <span lang={state.data.language} className="min-w-0 flex-1 break-words">
                                  {option}
                                </span>
                                {index === missed.correctIndex ? <Badge tone="success">{i.correctOption}</Badge> : null}
                                <span className="text-xs text-slate-500 tabular-nums">{i.chosen(missed.optionCounts[index] ?? 0)}</span>
                              </div>
                              <div className="h-1.5 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
                                <div className={`h-full rounded-full ${index === missed.correctIndex ? 'bg-emerald-600' : 'bg-amber-500'}`} style={{ width: `${share}%` }} />
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </li>
                  ))}
                </ol>
              )}
            </details>
          ))}
        </>
      )}
    </Card>
  );
}
