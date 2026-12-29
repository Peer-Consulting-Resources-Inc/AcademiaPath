'use client';

import { usePathname } from 'next/navigation';
import { useCallback, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { useWorkspace } from '@/components/session/WorkspaceProvider';
import { cn } from '@/lib/cn';
import { Header } from './Header';
import { useNavigationModel } from './NavLinks';
import { PreviewBanner } from './PreviewBanner';
import { Sidebar } from './Sidebar';
import { hasSidebar, PAGE_WIDTH, SIDEBAR_COOKIE, sidebarMode, WIDE_SCREEN, type SidebarChoice } from './sidebarState';

const onWidth = (changed: () => void) => {
  const media = window.matchMedia(WIDE_SCREEN);
  media.addEventListener('change', changed);
  return () => media.removeEventListener('change', changed);
};

/** Open or a rail (sidebarState): the widths come from classes, so the server and the first paint already agree. */
function useSidebar(initial: SidebarChoice | null) {
  const [choice, setChoice] = useState(initial);
  const mode = sidebarMode(choice, usePathname());
  const wide = useSyncExternalStore(onWidth, () => window.matchMedia(WIDE_SCREEN).matches, () => true);
  const collapsed = mode === 'rail' || (mode === 'auto' && !wide);
  const toggle = useCallback(() => {
    const next: SidebarChoice = collapsed ? 'open' : 'rail';
    setChoice(next);
    document.cookie = `${SIDEBAR_COOKIE}=${next}; Path=/; Max-Age=31536000; SameSite=Lax`;
  }, [collapsed]);
  return { mode, collapsed, toggle };
}

export function AppShell({ sidebarChoice, children }: { sidebarChoice: SidebarChoice | null; children: ReactNode }) {
  const { t } = useLocale();
  const { mode, collapsed, toggle } = useSidebar(sidebarChoice);
  const pathname = usePathname();
  const { session } = useSession();
  const workspace = useWorkspace();
  const model = useNavigationModel();
  // Until the session and its courses are known the sidebar's place is kept, so the page does not move sideways.
  const loading = session.status === 'loading' || (session.status === 'authenticated' && (workspace.status === 'idle' || workspace.status === 'loading'));
  const expected = loading && hasSidebar(pathname);
  const width = expected || model?.sections.length ? PAGE_WIDTH[mode] : 'max-w-6xl';
  return (
    <div className="flex min-h-screen flex-col bg-ivory">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-brand-700 focus:shadow-lg"
      >
        {t.common.skipToContent}
      </a>
      <Header />
      <div className="mt-3 flex flex-1">
        <Sidebar mode={mode} collapsed={collapsed} expected={expected} onToggle={toggle} />
        <div className="flex min-w-0 flex-1 flex-col bg-ivory">
          <main id="main-content" tabIndex={-1} className="flex-1 focus:outline-none">
            <div className={cn('mx-auto w-full px-4 py-8 sm:px-6 lg:px-8 lg:py-10', width)} data-page-width>
              <PreviewBanner />
              {children}
            </div>
          </main>
          <footer className="border-t border-slate-200 bg-white">
            <div className={cn('mx-auto flex w-full items-center gap-3 px-4 py-6 text-sm text-slate-600 sm:px-6 lg:px-8', width)}>
              <span aria-hidden="true" className="h-px w-8 bg-gold-400" />
              {t.common.footer}
            </div>
          </footer>
        </div>
      </div>
    </div>
  );
}
