'use client';

import Link, { useLinkStatus } from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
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
 * The name of an icon in the collapsed sidebar, beside it while its `group/tip` is hovered or holds the keyboard focus.
 * `fixed` without a position stays where it is written, outside the clipping of the scrolling column. Decorative: the
 * link or button already has the name.
 */
export function RailTip({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      data-rail-tip
      className="fixed left-[4.25rem] z-50 -mt-9 hidden rounded-md bg-slate-900 px-2.5 py-1.5 text-sm font-medium whitespace-nowrap text-white shadow-raised ring-1 ring-white/15 group-hover/tip:block group-has-[:focus-visible]/tip:block in-data-tips-off:!hidden"
    >
      {children}
    </span>
  );
}

/**
 * The sidebar sections, or (in the mobile menu, `withTopBar`) the top bar's links first and then the same sections.
 * Unread counts sit beside Messages and Notifications (AP-026). `rail`: icons only, named for assistive technology and,
 * on hover and focus, for everyone.
 */
export function NavLinks({ idPrefix, onNavigate, withTopBar = false, rail = false }: { idPrefix: string; onNavigate?: () => void; withTopBar?: boolean; rail?: boolean }) {
  const { t } = useLocale();
  const model = useNavigationModel();
  const { summary } = useUnreadSummary();
  const badges: Record<string, number> = { '/messages': summary?.unreadMessages ?? 0, '/notifications': summary?.unreadNotifications ?? 0 };
  if (!model) return null;
  const { pathname, topBar } = model;
  const sections: NavSection[] = withTopBar && topBar ? [{ id: 'top', title: t.nav.globalNav, items: [...topBar.links, ...topBar.icons] }, ...model.sections] : model.sections;
  if (!sections.length) return null;

  return (
    <div className={rail ? 'space-y-3' : 'space-y-6'}>
      {sections.map((section, sectionIndex) => {
        const headingId = `${idPrefix}-${section.id}`;
        return (
          <div key={section.id} className={rail && sectionIndex > 0 ? 'border-t border-white/15 pt-3' : undefined}>
            <p id={headingId} className={rail ? 'sr-only' : 'px-3 text-[0.7rem] font-semibold tracking-[0.14em] text-gold-300 uppercase'}>
              {section.title}
            </p>
            <ul aria-labelledby={headingId} className={rail ? 'space-y-0.5' : 'mt-2 space-y-0.5'}>
              {section.items.map((item) => {
                const active = isActivePath(pathname, item);
                if (item.inactive) {
                  return (
                    <li key={item.href} className="group/tip">
                      <span role="link" aria-disabled="true" title={t.courseHome.previewNotIncluded} className={cn('flex cursor-not-allowed items-center gap-3 border-l-2 border-transparent px-3 text-sm font-medium text-ivory/60', rail ? 'min-h-10' : 'py-2')}>
                        <Icon name={navIconFor(item.href)} className="h-[1.15rem] w-[1.15rem] shrink-0" />
                        <span className={rail ? 'sr-only' : 'min-w-0 break-words'}>{item.label}</span>
                      </span>
                      {rail ? <RailTip>{item.label}</RailTip> : null}
                    </li>
                  );
                }
                return (
                  <li key={item.href} className="group/tip">
                    <Link
                      href={`${item.href}${item.query ?? ''}`}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'rounded-md border-l-2 text-sm font-medium transition-colors',
                        rail ? 'flex min-h-10 items-center px-3' : 'block px-3 py-2',
                        active
                          ? 'border-gold-300 bg-white/10 text-white'
                          : 'border-transparent text-ivory/85 hover:bg-white/8 hover:text-white',
                      )}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-3">
                          <Icon name={navIconFor(item.href)} className={cn('h-[1.15rem] w-[1.15rem] shrink-0', active ? 'text-gold-200' : 'text-gold-300')} />
                          <span className={rail ? 'sr-only' : 'min-w-0 break-words'}>{item.label}</span>
                        </span>
                        {rail ? null : <NavPending />}
                        {badges[item.href] ? (
                          <span className="rounded-full bg-gold-400 px-2 py-0.5 text-xs font-bold text-slate-900" data-nav-badge={item.href}>
                            {badges[item.href]}
                            <span className="sr-only"> {t.messaging.messages.unread(badges[item.href]!)}</span>
                          </span>
                        ) : null}
                      </span>
                    </Link>
                    {rail ? <RailTip>{item.label}</RailTip> : null}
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
