'use client';

import Link, { useLinkStatus } from 'next/link';
import { usePathname } from 'next/navigation';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { useWorkspace } from '@/components/session/WorkspaceProvider';
import { useUnreadSummary } from '@/components/messaging/polling';
import { cn } from '@/lib/cn';
import { Icon, navIconFor } from './Heritage';
import { buildNavigation, buildPreviewNavigation, buildTopBar, isActivePath, type NavSection } from './navigation';
import { useStudentPreview } from './studentPreview';

/** Immediate feedback on the link just followed while its page loads (decorative; the page announces loading). */
export function NavPending() {
  const { pending } = useLinkStatus();
  return pending ? (
    <span aria-hidden="true" data-nav-pending="" className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-gold-300" />
  ) : null;
}

/**
 * The navigation model for the current page and session (AP-UI-02): the top bar (text links, icon links, profile menu
 * links) and the sidebar sections (course navigation, then the administration groups). Null while the session loads.
 * AP-UX-01: while the course team previews a course as a student, both are what a student of that course gets.
 */
export function useNavigationModel() {
  const pathname = usePathname();
  const { session } = useSession();
  const { t } = useLocale();
  const { roleByCourse, managedPrograms, courses } = useWorkspace();
  const preview = useStudentPreview();
  if (session.status === 'loading') return null;
  const user = session.status === 'authenticated' ? session.user : null;
  if (preview) {
    return {
      pathname,
      topBar: buildTopBar(t, { systemRole: 'user' }, new Map([[preview.courseId, 'student' as const]])),
      sections: buildPreviewNavigation(t, preview.courseId, courses.find((course) => course.id === preview.courseId)?.programType),
    };
  }
  return {
    pathname,
    topBar: buildTopBar(t, user, roleByCourse, managedPrograms.length > 0),
    sections: buildNavigation(t, user, pathname, roleByCourse, new Map(courses.map((course) => [course.id, course.programType]))),
  };
}

/**
 * The sidebar sections, or (in the mobile menu, `withTopBar`) the top bar's links first and then the same sections.
 * Unread counts sit beside Messages and Notifications (AP-026).
 */
export function NavLinks({ idPrefix, onNavigate, withTopBar = false }: { idPrefix: string; onNavigate?: () => void; withTopBar?: boolean }) {
  const { t } = useLocale();
  const model = useNavigationModel();
  const { summary } = useUnreadSummary();
  const badges: Record<string, number> = { '/messages': summary?.unreadMessages ?? 0, '/notifications': summary?.unreadNotifications ?? 0 };
  if (!model) return null;
  const { pathname, topBar } = model;
  const sections: NavSection[] = withTopBar && topBar ? [{ id: 'top', title: t.nav.globalNav, items: [...topBar.links, ...topBar.icons] }, ...model.sections] : model.sections;
  if (!sections.length) return null;

  return (
    <div className="space-y-6">
      {sections.map((section) => {
        const headingId = `${idPrefix}-${section.id}`;
        return (
          <div key={section.id}>
            <p id={headingId} className="px-3 text-[0.7rem] font-semibold tracking-[0.14em] text-gold-300 uppercase">
              {section.title}
            </p>
            <ul aria-labelledby={headingId} className="mt-2 space-y-0.5">
              {section.items.map((item) => {
                const active = isActivePath(pathname, item);
                if (item.inactive) {
                  return (
                    <li key={item.href}>
                      <span role="link" aria-disabled="true" title={t.courseHome.previewNotIncluded} className="flex cursor-not-allowed items-center gap-3 border-l-2 border-transparent px-3 py-2 text-sm font-medium text-ivory/60">
                        <Icon name={navIconFor(item.href)} className="h-[1.15rem] w-[1.15rem] shrink-0" />
                        <span className="min-w-0 break-words">{item.label}</span>
                      </span>
                    </li>
                  );
                }
                return (
                  <li key={item.href}>
                    <Link
                      href={`${item.href}${item.query ?? ''}`}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'block rounded-md border-l-2 px-3 py-2 text-sm font-medium transition-colors',
                        active
                          ? 'border-gold-300 bg-white/10 text-white'
                          : 'border-transparent text-ivory/85 hover:bg-white/8 hover:text-white',
                      )}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-3">
                          <Icon name={navIconFor(item.href)} className={cn('h-[1.15rem] w-[1.15rem] shrink-0', active ? 'text-gold-200' : 'text-gold-300')} />
                          <span className="min-w-0 break-words">{item.label}</span>
                        </span>
                        <NavPending />
                        {badges[item.href] ? (
                          <span className="rounded-full bg-gold-400 px-2 py-0.5 text-xs font-bold text-slate-900" data-nav-badge={item.href}>
                            {badges[item.href]}
                            <span className="sr-only"> {t.messaging.messages.unread(badges[item.href]!)}</span>
                          </span>
                        ) : null}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
