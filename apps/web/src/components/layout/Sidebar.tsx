'use client';

import { useLocale } from '@/components/i18n/LocaleProvider';
import { NavLinks } from './NavLinks';

/**
 * Persistent navigation for large screens; hidden (and removed from the accessibility tree) below `lg`.
 * Deep navy (the `forest` tokens); items and order come from navigation.ts unchanged.
 */
export function Sidebar() {
  const { t } = useLocale();
  return (
    <aside className="on-dark relative hidden w-64 shrink-0 bg-forest-900 lg:block">
      {/* One scrolling column below the sticky header. */}
      <div className="sticky top-16 flex h-[calc(100vh-4rem)] flex-col overflow-y-auto">
        <nav aria-label={t.nav.main} className="px-3 py-6">
          <NavLinks idPrefix="sidebar-nav" />
        </nav>
      </div>
    </aside>
  );
}
