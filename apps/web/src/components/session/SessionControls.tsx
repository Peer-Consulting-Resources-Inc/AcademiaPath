'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useNavigationModel } from '@/components/layout/NavLinks';
import { isActivePath } from '@/components/layout/navigation';
import { useStudentPreview } from '@/components/layout/studentPreview';
import { buttonClasses } from '@/components/ui/Button';
import type { CourseRole, CurrentUser } from '@/lib/api/types';
import type { Messages } from '@/lib/i18n/messages';
import { useSession } from './SessionProvider';
import { useWorkspace } from './WorkspaceProvider';

const ROLE_ORDER: CourseRole[] = ['design_team', 'instructor', 'non_editing_instructor', 'student'];

/** System role for administrators, otherwise the course roles actually held (they differ per course). */
export function roleSummary(t: Messages, systemRole: 'administrator' | 'user', rolesHeld: Set<CourseRole>): string {
  if (systemRole === 'administrator') return t.roles.administrator;
  const held = ROLE_ORDER.filter((role) => rolesHeld.has(role)).map((role) => t.roles[role]);
  return held.length ? held.join(' · ') : t.roles.user;
}

/** Header sign-in link, or (signed in) the profile menu. Signing out ends the server session (HttpOnly cookie). */
export function SessionControls() {
  const { session } = useSession();
  const { t } = useLocale();
  if (session.status === 'loading') return null;
  if (session.status === 'unauthenticated') {
    return (
      <Link href="/login" className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
        {t.common.signIn}
      </Link>
    );
  }
  return <ProfileMenu user={session.user} />;
}

const PROFILE_MENU_ID = 'profile-menu';

/**
 * AP-UI-02: the profile menu behind the initials: who is signed in, My certificates, My groups (students), notification
 * preferences, Academic management (program managers) and Sign out. A disclosure: Escape or a click outside closes it,
 * and Escape returns focus to the button.
 */
function ProfileMenu({ user }: { user: CurrentUser }) {
  const { signOut } = useSession();
  const { rolesHeld } = useWorkspace();
  const { t } = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const model = useNavigationModel();
  const preview = useStudentPreview();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panelRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open]);

  const name = `${user.givenName} ${user.familyName}`;
  const onSignOut = async () => {
    setPending(true);
    setFailed(false);
    try {
      await signOut();
      router.push('/login');
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={PROFILE_MENU_ID}
        aria-label={t.nav.accountMenu(name)}
        onClick={() => setOpen((value) => !value)}
        className="flex h-10 items-center gap-1.5 rounded-full pr-1 text-slate-600 hover:bg-slate-100"
        data-profile-button
      >
        <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand-600 text-sm font-bold text-white">
          {`${user.givenName.charAt(0)}${user.familyName.charAt(0)}`.toUpperCase()}
        </span>
        <svg viewBox="0 0 20 20" fill="currentColor" className="hidden h-4 w-4 sm:block" aria-hidden="true">
          <path fillRule="evenodd" d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z" clipRule="evenodd" />
        </svg>
      </button>
      {open ? (
        <div
          id={PROFILE_MENU_ID}
          ref={panelRef}
          className="on-light absolute top-full right-0 z-50 mt-2 w-72 max-w-[calc(100vw-1.5rem)] rounded-xl border border-slate-200 bg-white p-2 text-slate-900 shadow-raised"
          data-profile-menu
        >
          <div className="border-b border-slate-200 px-3 pt-1 pb-2">
            <p className="font-semibold break-words">{name}</p>
            <p className="text-xs text-slate-600">{preview ? t.courseHome.previewLabel : roleSummary(t, user.systemRole, rolesHeld)}</p>
          </div>
          <ul className="py-1">
            {(model?.topBar?.profile ?? []).map((item) => (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={isActivePath(pathname, item) ? 'page' : undefined}
                  onClick={() => setOpen(false)}
                  className="block rounded-lg px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-100 hover:text-brand-700 aria-[current=page]:text-brand-700"
                >
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
          <div className="border-t border-slate-200 pt-1">
            <button
              type="button"
              onClick={() => void onSignOut()}
              disabled={pending}
              className="block w-full rounded-lg px-3 py-2 text-left text-sm font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
            >
              {pending ? t.common.signingOut : t.common.signOut}
            </button>
          </div>
        </div>
      ) : null}
      {failed ? (
        <span role="alert" className="sr-only">
          {t.common.loadError}
        </span>
      ) : null}
    </div>
  );
}

/** Identity line for the mobile navigation panel. */
export function SessionSummary() {
  const { session } = useSession();
  const { rolesHeld } = useWorkspace();
  const { t } = useLocale();
  const preview = useStudentPreview();
  if (session.status !== 'authenticated') return null;
  return (
    <p className="mb-4 border-b border-gold-400/30 px-3 pb-3 text-sm text-ivory/80">
      {t.session.signedInAs}{' '}
      <span className="font-medium text-ivory">
        {session.user.givenName} {session.user.familyName}
      </span>{' '}
      ({preview ? t.courseHome.previewLabel : roleSummary(t, session.user.systemRole, rolesHeld)})
    </p>
  );
}
