'use client';

import { useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { cn } from '@/lib/cn';
import { Icon } from './Heritage';
import { NavLinks, RailTip, useNavigationModel } from './NavLinks';
import { SIDEBAR_WIDTH, type SidebarMode } from './sidebarState';

const NAV_ID = 'sidebar-navigation';

/**
 * Persistent navigation for large screens; hidden (and removed from the accessibility tree) below `lg`. Deep navy (the
 * `forest` tokens). AP-UI-02: it holds the course navigation and the administration groups (the workspace links are in
 * the top bar), so pages outside a course have no sidebar unless the user is an administrator. AP-REBUILD-01 C1: a
 * button makes it a narrow rail of icons, which show their names on hover and focus.
 */
export function Sidebar({ mode, collapsed, expected, onToggle }: { mode: SidebarMode; collapsed: boolean; expected: boolean; onToggle: () => void }) {
  const { t } = useLocale();
  const model = useNavigationModel();
  /** Escape hides the names until the pointer or the focus moves on. */
  const [tipsOff, setTipsOff] = useState(false);
  const empty = !model || model.sections.length === 0;
  if (empty && !expected) return null;
  const label = collapsed ? t.nav.expandSidebar : t.nav.collapseSidebar;
  return (
    <aside className={cn('on-dark relative hidden shrink-0 bg-forest-900 lg:block', SIDEBAR_WIDTH[mode])} data-sidebar={empty ? 'loading' : collapsed ? 'rail' : 'open'}>
      {empty ? null : (
        /* One scrolling column below the floating header (0.75 rem margin + 4 rem bar + 0.75 rem gap). */
        <div
          className="sticky top-[5.5rem] flex h-[calc(100vh-5.5rem)] flex-col overflow-x-hidden overflow-y-auto [scrollbar-width:thin]"
          data-tips-off={tipsOff ? '' : undefined}
          onKeyDown={(event) => event.key === 'Escape' && setTipsOff(true)}
          onBlur={() => setTipsOff(false)}
          onMouseOver={() => tipsOff && setTipsOff(false)}
        >
          <div className={cn('group/tip pt-3', collapsed ? 'px-2' : 'flex justify-end px-3')}>
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-controls={NAV_ID}
              onClick={onToggle}
              data-sidebar-toggle
              className={cn('inline-flex min-h-10 items-center justify-center gap-2 rounded-md text-sm font-medium text-ivory/85 hover:bg-white/8 hover:text-white', collapsed ? 'w-full' : 'px-3')}
            >
              <Icon name={collapsed ? 'expand' : 'collapse'} className="h-5 w-5 shrink-0 text-gold-300" />
              <span className={collapsed ? 'sr-only' : undefined}>{label}</span>
            </button>
            {collapsed ? <RailTip>{label}</RailTip> : null}
          </div>
          <nav id={NAV_ID} aria-label={t.nav.main} className={collapsed ? 'px-2 pt-2 pb-6' : 'px-3 pt-3 pb-6'}>
            <NavLinks idPrefix="sidebar-nav" rail={collapsed} />
          </nav>
        </div>
      )}
    </aside>
  );
}
