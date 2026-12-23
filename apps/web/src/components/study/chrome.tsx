'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { buttonClasses } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { useStudentView } from '@/components/layout/studentPreview';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Activity, Course, CurrentUser, StudyPackProgress, StudyPackStudentOutline } from '@/lib/api/types';

export type StudyTab = 'read' | 'flashcards' | 'practice' | 'exam';
export type StudyBase = { user: CurrentUser; course: Course; activity: Activity; outline: StudyPackStudentOutline; progress: StudyPackProgress };

export const studyHref = (courseId: string, activityId: string, tab: StudyTab = 'read', query = '') =>
  `/courses/${courseId}/activities/${activityId}/study${tab === 'read' ? '' : `/${tab}`}${query}`;

/**
 * `studyHref` for links on a page: opened from the course team's student preview, study pages stay in it (AP-UX-01).
 */
export function useStudyHref(): typeof studyHref {
  const studentView = useStudentView();
  return (courseId, activityId, tab, query = '') => studyHref(courseId, activityId, tab, studentView ? `${query}${query ? '&' : '?'}view=student` : query);
}

/** The document a study pack belongs to, in the same view. */
export function useDocumentHref(courseId: string, activityId: string): string {
  return `/courses/${courseId}/activities/${activityId}${useStudentView() ? '?view=student' : ''}`;
}

export function SectionsBar({ read, total, percent }: { read: number; total: number; percent: number }) {
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  return (
    <div className="flex items-center gap-2">
      <div
        role="progressbar"
        aria-label={r.progressHeading}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${r.sectionsRead(read, total)} (${r.percentRead(percent)})`}
        className="h-1.5 w-full max-w-48 overflow-hidden rounded-full bg-slate-100 ring-1 ring-slate-200/70 ring-inset"
      >
        <div className={`h-full rounded-full ${percent === 100 ? 'bg-emerald-600' : 'bg-brand-600'}`} style={{ width: `${percent}%` }} />
      </div>
      <span className="text-xs whitespace-nowrap text-slate-500">{r.percentRead(percent)}</span>
    </div>
  );
}

/**
 * The study pack's white floating top bar: back to the document, the title and reading progress, page actions, and the
 * Read · Flashcards · Practice · Mock exam tabs. On phones the actions and tabs wrap below the title.
 */
export function StudyTopBar({
  courseId,
  activityId,
  title,
  read,
  total,
  current,
  actions,
}: {
  courseId: string;
  activityId: string;
  title: string;
  read: number;
  total: number;
  current: StudyTab;
  actions?: ReactNode;
}) {
  const studyHref = useStudyHref();
  const documentHref = useDocumentHref(courseId, activityId);
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  const percent = total ? Math.round((read / total) * 100) : 0;
  const tabs: StudyTab[] = ['read', 'flashcards', 'practice', 'exam'];
  return (
    <div className="sticky top-[5.5rem] z-30 space-y-2 rounded-2xl bg-white/95 px-3 py-2 shadow-lg ring-1 ring-slate-200 backdrop-blur" data-testid="reader-top-bar">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Link href={documentHref} className={buttonClasses({ variant: 'ghost', size: 'sm', className: 'shrink-0' })}>
          <span aria-hidden="true">←</span>
          <span className="sr-only sm:not-sr-only sm:ml-1">{r.backToDocument}</span>
        </Link>
        <div className="min-w-0 flex-1 basis-40">
          <p className="truncate text-sm font-semibold text-slate-900">{title}</p>
          <SectionsBar read={read} total={total} percent={percent} />
        </div>
        {actions ? <div className="flex w-full justify-end gap-2 sm:w-auto">{actions}</div> : null}
      </div>
      <nav aria-label={t.studyPacks.tabs.label}>
        <ul className="flex flex-wrap gap-1">
          {tabs.map((tab) => (
            <li key={tab}>
              <Link
                href={studyHref(courseId, activityId, tab)}
                aria-current={tab === current ? 'page' : undefined}
                className={`block rounded-full px-3 py-1 text-sm whitespace-nowrap ${tab === current ? 'bg-brand-600 font-semibold text-white' : 'text-slate-700 hover:bg-slate-100'}`}
              >
                {t.studyPacks.tabs[tab]}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

/**
 * Loads what every study pack page needs (approved pack only) and renders the top bar above the page. `embedded`
 * (AP-PROG-02): inside a course home tab, without the reader's own top bar.
 */
export function StudyFrame({
  courseId,
  activityId,
  current,
  embedded = false,
  children,
}: {
  courseId: string;
  activityId: string;
  current: StudyTab;
  embedded?: boolean;
  children: (base: StudyBase, refreshProgress: () => Promise<void>) => ReactNode;
}) {
  return <RequireAuth>{(user) => <Frame courseId={courseId} activityId={activityId} current={current} embedded={embedded} user={user} render={children} />}</RequireAuth>;
}

function Frame({
  courseId,
  activityId,
  current,
  embedded,
  user,
  render,
}: {
  courseId: string;
  activityId: string;
  current: StudyTab;
  embedded: boolean;
  user: CurrentUser;
  render: (base: StudyBase, refreshProgress: () => Promise<void>) => ReactNode;
}) {
  const documentHref = useDocumentHref(courseId, activityId);
  const { t } = useLocale();
  const r = t.studyPacks.reader;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<{ status: 'loading' | 'missing' | 'error' } | { status: 'ready'; base: StudyBase }>({ status: 'loading' });

  useEffect(() => {
    let active = true;
    Promise.all([api.getCourse(courseId), api.getActivity(courseId, activityId), api.getStudyPackOutline(courseId, activityId), api.getStudyPackProgress(courseId, activityId)]).then(
      ([course, activity, outline, progress]) => active && setState({ status: 'ready', base: { user, course, activity, outline, progress } }),
      (failure: unknown) => {
        if (isApiError(failure, 401)) handleUnauthorized();
        if (active) setState({ status: isApiError(failure, 404) || isApiError(failure, 403) ? 'missing' : 'error' });
      },
    );
    return () => {
      active = false;
    };
  }, [courseId, activityId, user, handleUnauthorized]);

  const refreshProgress = useCallback(async () => {
    try {
      const progress = await api.getStudyPackProgress(courseId, activityId);
      setState((current) => (current.status === 'ready' ? { status: 'ready', base: { ...current.base, progress } } : current));
    } catch (failure) {
      if (isApiError(failure, 401)) handleUnauthorized();
    }
  }, [courseId, activityId, handleUnauthorized]);

  if (state.status === 'loading') {
    return (
      <p role="status" className="text-sm text-slate-600">
        {r.loading}
      </p>
    );
  }
  if (state.status !== 'ready') {
    return (
      <EmptyState
        titleAs={embedded ? 'h2' : 'h1'}
        title={t.studyPacks.heading}
        description={state.status === 'missing' ? r.unavailable : r.loadError}
        action={
          <Link href={documentHref} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
            {r.backToDocument}
          </Link>
        }
      />
    );
  }
  const { base } = state;
  if (embedded) return <>{render(base, refreshProgress)}</>;
  const total = base.outline.modules.reduce((sum, module) => sum + module.sections.length, 0);
  return (
    <div className="space-y-6">
      <StudyTopBar courseId={courseId} activityId={activityId} title={base.activity.title} read={base.progress.readSectionIds.length} total={total} current={current} />
      {render(base, refreshProgress)}
    </div>
  );
}
