'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LanguageSwitcher, useLocale } from '@/components/i18n/LocaleProvider';
import { useUnreadSummary } from '@/components/messaging/polling';
import { SessionControls } from '@/components/session/SessionControls';
import { useSession } from '@/components/session/SessionProvider';
import { landingPathFor } from '@/components/session/WorkspaceProvider';
import { BrandMark, Icon, type IconName } from './Heritage';
import { MobileNav } from './MobileNav';
import { NavPending, useNavigationModel } from './NavLinks';
import { isActivePath } from './navigation';

export { BrandMark };

/**
 * AP-UI-02: an icon link in the top bar (Messages, Notifications) with the caller's unread count (AP-026 data; display
 * only). The accessible name is the label plus the count.
 */
function IconLink({ href, label, icon, unread, unreadLabel, data }: { href: string; label: string; icon: IconName; unread: number; unreadLabel: (n: number) => string; data: string }) {
  const pathname = usePathname();
  const active = isActivePath(pathname, { href, exact: href === '/notifications' });
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className="relative inline-flex h-10 w-10 items-center justify-center rounded-lg text-white/90 hover:bg-white/10 hover:text-white aria-[current=page]:bg-white/10 aria-[current=page]:text-white"
      {...{ [data]: unread }}
    >
      <Icon name={icon} className="h-5 w-5" />
      <span className="sr-only">
        {label}
        {unread ? ` (${unreadLabel(unread)})` : ''}
      </span>
      {unread ? (
        <span aria-hidden="true" className="absolute top-1 right-1 min-w-4 rounded-full bg-gold-400 px-1 text-center text-[0.65rem] leading-4 font-bold text-slate-900">
          {unread > 99 ? '99+' : unread}
        </span>
      ) : null}
    </Link>
  );
}

/** The top bar's text links (Home, My courses, Calendar) on large screens; the mobile menu repeats them. */
function TopBarLinks() {
  const { t } = useLocale();
  const model = useNavigationModel();
  if (!model?.topBar) return null;
  return (
    <nav aria-label={t.nav.globalNav} className="hidden lg:block" data-top-nav>
      <ul className="flex items-center gap-1">
        {model.topBar.links.map((item) => (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={isActivePath(model.pathname, item) ? 'page' : undefined}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-white/85 hover:bg-white/10 hover:text-white aria-[current=page]:bg-white/10 aria-[current=page]:text-white"
            >
              {item.label}
              <NavPending />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function TopBarIcons() {
  const { t } = useLocale();
  const { session } = useSession();
  const { summary } = useUnreadSummary();
  if (session.status !== 'authenticated') return null;
  return (
    <>
      <IconLink
        href="/messages"
        label={t.nav.messages}
        icon="chat"
        unread={summary?.unreadMessages ?? 0}
        unreadLabel={t.messaging.dashboard.unreadMessages}
        data="data-header-messages"
      />
      <IconLink
        href="/notifications"
        label={t.nav.notifications}
        icon="bell"
        unread={summary?.unreadNotifications ?? 0}
        unreadLabel={t.messaging.dashboard.unreadNotifications}
        data="data-header-notifications"
      />
    </>
  );
}

/**
 * The slim top bar (AP-UI-02): the brand, Home, My courses and Calendar; Messages and Notifications with their unread
 * counts; EN/ES; and the profile menu. Below `lg` the text links move into the menu.
 */
export function Header() {
  const { t } = useLocale();
  const { session } = useSession();
  const home = session.status === 'authenticated' ? landingPathFor(session.user) : '/';
  return (
    <header className="on-dark sticky top-0 z-40 border-b border-white/10 bg-brand-600 text-white">
      <div className="relative flex h-16 items-center justify-between gap-2 px-3 sm:gap-3 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-4 xl:gap-6">
          <Link href={home} className="flex min-w-0 items-center gap-2.5 rounded-md" aria-label={`${t.common.appName} — ${t.nav.home}`}>
            <BrandMark className="h-9 w-9 shrink-0" />
            {/* Wordmark hidden on very narrow screens so the icons, language toggle, profile and menu fit. */}
            <span className="hidden text-lg font-bold tracking-tight text-white min-[440px]:inline">AcademiaPath</span>
          </Link>
          <TopBarLinks />
        </div>
        <div className="flex items-center gap-1 sm:gap-2">
          <TopBarIcons />
          <LanguageSwitcher />
          <SessionControls />
          <MobileNav />
        </div>
      </div>
    </header>
  );
}
