'use client';

import Link from 'next/link';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { Badge } from '@/components/ui/Badge';
import { buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import type { StudyPackCourseSummaryItem } from '@/lib/api/types';
import { SectionsBar, studyHref, useStudyHref } from './chrome';
import { percentOf } from './courseModules';

export const STATE_TONES = { not_started: 'neutral', reading: 'brand', practising: 'gold', mastered: 'success' } as const;

/** Where Start/Continue opens the reader: the section to continue at, or the module's first page. */
export const continueHref = (courseId: string, item: StudyPackCourseSummaryItem, href = studyHref) =>
  href(courseId, item.activityId, 'read', item.started && item.continue ? `?section=${encodeURIComponent(item.continue.sectionId)}` : '?module=m1');

/**
 * AP-STUDY-04 a study pack the student may read, on its document's page and (`embedded`) in its section's card on the
 * course home: a document is one module (AP-REBUILD-01 C1), with its state (Not started · Reading · Practising ·
 * Mastered), sections read, Start/Continue, and its flashcards, practice and mock exam where it has any. The student's
 * own figures only.
 */
export function StudyPackOverview({ courseId, item, embedded = false }: { courseId: string; item: StudyPackCourseSummaryItem; embedded?: boolean }) {
  const { t } = useLocale();
  const h = t.studyPacks.home;
  const href = useStudyHref();
  const [module] = item.modules;
  const headingId = `study-pack-${item.activityId}`;
  const Title = embedded ? 'h4' : 'h3';
  const extra = (tab: 'flashcards' | 'practice', label: string, query = '') => (
    <Link href={href(courseId, item.activityId, tab, query)} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
      {label}
      {tab === 'flashcards' && item.dueCards ? <span className="rounded-full bg-brand-600 px-1.5 text-xs font-bold text-white">{item.dueCards}</span> : null}
      {tab === 'flashcards' ? <span className="sr-only">: {h.dueCards(item.dueCards)}</span> : null}
    </Link>
  );
  return (
    <Card as="article" padding={embedded ? 'none' : 'md'} aria-labelledby={headingId} className={embedded ? 'space-y-4 bg-slate-50 p-4 shadow-none sm:p-5' : 'space-y-4'} data-study-pack={item.activityId}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <Title id={headingId} className={`font-semibold break-words text-slate-900 ${embedded ? 'text-base' : 'text-lg'}`}>
            {embedded ? <span className="sr-only">{t.courseHome.studyPack}: </span> : null}
            {item.title}
          </Title>
          <Badge tone="brand" wrap>
            {t.studyPacks.label}
          </Badge>
        </div>
        <Link href={continueHref(courseId, item, href)} className={buttonClasses({ size: 'sm' })} data-testid="study-pack-continue">
          {item.started ? h.continue : h.start}
          <span className="sr-only">: {item.title}</span>
        </Link>
      </div>
      {module ? (
        <div className="space-y-2" data-module={module.id} data-state={module.state}>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-600">
            <Badge tone={STATE_TONES[module.state]}>{t.studyPacks.states[module.state]}</Badge>
            <span>{t.studyPacks.reader.sectionsRead(item.readCount, item.sectionCount)}</span>
            <span>{t.studyPacks.reader.minutes(module.readingMinutes)}</span>
            {module.bestPracticePercent !== null ? <span>{h.bestScore(module.bestPracticePercent)}</span> : null}
          </p>
          <SectionsBar read={item.readCount} total={item.sectionCount} percent={percentOf(item.readCount, item.sectionCount)} />
        </div>
      ) : null}
      {item.cardCount || module?.practiceQuestionCount ? (
        <div className="flex flex-wrap gap-2">
          {item.cardCount ? extra('flashcards', h.reviewCards) : null}
          {module?.practiceQuestionCount ? extra('practice', h.practice, '?module=m1') : null}
        </div>
      ) : null}
    </Card>
  );
}
