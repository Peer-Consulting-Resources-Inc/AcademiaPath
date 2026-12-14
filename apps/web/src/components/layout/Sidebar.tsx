'use client';

import { useLocale } from '@/components/i18n/LocaleProvider';
import { NavLinks, useNavigationModel } from './NavLinks';

/**
 * Persistent navigation for large screens; hidden (and removed from the accessibility tree) below `lg`. Deep navy (the
 * `forest` tokens). AP-UI-02: it holds the course navigation and the administration groups (the workspace links are in
 * the top bar), so pages outside a course have no sidebar unless the user is an administrator.
 */
export function Sidebar() {
  const { t } = useLocale();
  const model = useNavigationModel();
  if (!model || model.sections.length === 0) return null;
  return (
    <aside className="on-dark relative hidden w-64 shrink-0 bg-forest-900 lg:block">
      {/* One scrolling column below the floating header (0.75 rem margin + 4 rem bar + 0.75 rem gap). */}
      <div className="sticky top-[5.5rem] flex h-[calc(100vh-5.5rem)] flex-col overflow-y-auto">
        <nav aria-label={t.nav.main} className="px-3 py-6">
          <NavLinks idPrefix="sidebar-nav" />
        </nav>
      </div>
    </aside>
  );
}
