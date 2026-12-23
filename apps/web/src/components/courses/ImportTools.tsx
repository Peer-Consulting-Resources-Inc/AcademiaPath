'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { contentAbilities } from '@/components/content/contentDisplay';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { RequireAuth } from '@/components/session/RequireAuth';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { buttonClasses } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Course, CurrentUser } from '@/lib/api/types';

type State = { status: 'loading' } | { status: 'not-found' } | { status: 'error'; error: unknown } | { status: 'ready'; course: Course };

export function ImportTools({ courseId }: { courseId: string }) {
  return <RequireAuth>{(user) => <Content courseId={courseId} user={user} />}</RequireAuth>;
}

/** AP-UX-01: the package checks (AP-033B, AP-038D) for a course's content editors, away from the course home. */
function Content({ courseId, user }: { courseId: string; user: CurrentUser }) {
  const { t, locale } = useLocale();
  const c = t.courseHome.importTools;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [scormAvailable, setScormAvailable] = useState(false);
  useEffect(() => {
    let active = true;
    api.getCourse(courseId).then(
      (course) => active && setState({ status: 'ready', course }),
      (error: unknown) => {
        if (isApiError(error, 401)) handleUnauthorized();
        if (active) setState(isApiError(error, 404) || isApiError(error, 400) ? { status: 'not-found' } : { status: 'error', error });
      },
    );
    api.scormAvailability().then(
      (value) => active && setScormAvailable(value.available),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [courseId, handleUnauthorized]);

  if (state.status === 'loading') {
    return (
      <p role="status" className="text-sm text-slate-600">
        {t.scorm.loading}
      </p>
    );
  }
  if (state.status === 'not-found') return <EmptyState titleAs="h1" title={t.scorm.notFound} />;
  if (state.status === 'error') return <Alert tone="error">{describeApiError(state.error, locale)}</Alert>;
  const { course } = state;
  const allowed = contentAbilities(user, course.viewerRole).edit;
  const tools = [
    { key: 'scorm', href: `/courses/${course.id}/scorm-inspection`, title: t.scorm.libraryLink, text: scormAvailable ? t.scorm.libraryHintNow : t.scorm.libraryHint },
    { key: 'cartridge', href: `/courses/${course.id}/cartridge-inspection`, title: t.cartridge.libraryLink, text: t.cartridge.libraryHint },
  ];
  return (
    <div className="space-y-6">
      <PageHeader
        title={c.title}
        description={allowed ? c.intro : undefined}
        kicker={course.code}
        breadcrumbLabel={t.common.breadcrumb}
        breadcrumbs={[{ label: t.nav.myCourses, href: '/courses' }, { label: course.title, href: `/courses/${course.id}` }, { label: c.title }]}
      />
      {/* The API decides (403 otherwise); people who cannot edit content are told so. */}
      {allowed ? (
        <div className="grid gap-4 md:grid-cols-2">
          {tools.map((tool) => (
            <Card key={tool.key} as="section" aria-labelledby={`import-tool-${tool.key}`} className="flex flex-col items-start gap-3">
              <h2 id={`import-tool-${tool.key}`} className="text-lg font-semibold text-brand-600">
                {tool.title}
              </h2>
              <p className="text-sm text-slate-600">{tool.text}</p>
              <Link href={tool.href} className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'mt-auto' })} data-import-tool={tool.key} aria-label={`${c.open}: ${tool.title}`}>
                {c.open}
              </Link>
            </Card>
          ))}
        </div>
      ) : (
        <EmptyState title={c.title} description={c.forbidden} />
      )}
    </div>
  );
}
