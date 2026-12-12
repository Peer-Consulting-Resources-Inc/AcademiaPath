'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { useWorkspace } from '@/components/session/WorkspaceProvider';
import { cn } from '@/lib/cn';
import { discussionTabs, isActivePath, liveClassTabs, type NavItem } from './navigation';

/**
 * AP-UI-02: a small tab strip shared by pages that sit under one course link ("Live classes": calendar and recordings;
 * "Discussion": forum, messages and groups). It shows only the tabs the role may use; every page still checks access.
 */
function TabStrip({ label, tabs }: { label: string; tabs: NavItem[] }) {
  const pathname = usePathname();
  if (tabs.length < 2) return null;
  return (
    <nav aria-label={label} data-course-tabs={label}>
      <ul className="flex flex-wrap gap-1 border-b border-slate-200">
        {tabs.map((tab) => {
          const active = isActivePath(pathname, tab);
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  '-mb-px inline-flex min-h-10 items-center border-b-2 px-3 text-sm font-semibold transition-colors',
                  active ? 'border-brand-700 text-brand-700' : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900',
                )}
              >
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** Calendar | Recordings. */
export function LiveClassTabs({ courseId }: { courseId: string }) {
  const { t } = useLocale();
  return <TabStrip label={t.nav.liveClasses} tabs={liveClassTabs(t, courseId)} />;
}

/** Forum | Messages | Groups, for the tabs the caller's course role may use. */
export function DiscussionTabs({ courseId }: { courseId: string }) {
  const { t } = useLocale();
  const { session } = useSession();
  const { roleByCourse } = useWorkspace();
  if (session.status !== 'authenticated') return null;
  const tabs = discussionTabs(t, courseId, roleByCourse.get(courseId) ?? null, session.user.systemRole === 'administrator');
  return <TabStrip label={t.nav.discussion} tabs={tabs} />;
}
