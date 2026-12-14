'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { Icon, type IconName } from '@/components/layout/Heritage';
import { useSession } from '@/components/session/SessionProvider';
import { Card } from '@/components/ui/Card';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { AppNotification } from '@/lib/api/types';
import { formatDateTime } from '@/lib/i18n/messages';

const ACTIVITY_SHOWN = 5;

function PanelHeading({ id, icon, children }: { id: string; icon: IconName; children: string }) {
  return (
    <h2 id={id} className="flex items-center gap-2 text-lg font-semibold text-brand-600">
      <Icon name={icon} className="h-5 w-5 shrink-0 text-gold-600" />
      {children}
    </h2>
  );
}

type ActivityState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; items: AppNotification[] };

/** Recent activity: the person's latest notifications (real events chosen by the API; read-only here). */
export function DashboardRecentActivity() {
  const { t, locale } = useLocale();
  const d = t.dashboard;
  const n = t.messaging.notifications;
  const { handleUnauthorized } = useSession();
  const [state, setState] = useState<ActivityState>({ status: 'loading' });
  useEffect(() => {
    let active = true;
    api
      .myNotifications()
      .then((page) => active && setState({ status: 'ready', items: page.items.slice(0, ACTIVITY_SHOWN) }))
      .catch((error: unknown) => {
        if (isApiError(error, 401)) handleUnauthorized();
        if (active) setState({ status: 'error' });
      });
    return () => {
      active = false;
    };
  }, [handleUnauthorized]);
  return (
    <Card as="section" aria-labelledby="dashboard-activity" className="space-y-3" data-dashboard-activity>
      <PanelHeading id="dashboard-activity" icon="trend">
        {d.recentActivity}
      </PanelHeading>
      {state.status === 'loading' ? (
        <p className="text-sm text-slate-600">{t.common.loading}</p>
      ) : state.status === 'error' ? (
        <p className="text-sm text-slate-600">{t.common.loadError}</p>
      ) : state.items.length === 0 ? (
        <p className="text-sm text-slate-600">{d.noActivity}</p>
      ) : (
        <ol className="space-y-3 border-l border-gold-400/50 pl-4">
          {state.items.map((item) => (
            <li key={item.id} className="relative">
              <span aria-hidden="true" className={`absolute top-1.5 -left-[1.3rem] h-2 w-2 rounded-full ring-2 ring-white ${item.read ? 'bg-slate-300' : 'bg-brand-600'}`} />
              <Link href={item.link} className={`block text-sm break-words hover:text-brand-700 hover:underline ${item.read ? 'text-slate-700' : 'font-medium text-slate-900'}`}>
                {n.text[item.type](item.data)}
              </Link>
              <p className="text-xs text-slate-600">
                {formatDateTime(item.eventAt, locale)}
                {!item.read ? ` · ${n.unreadBadge}` : ''}
              </p>
            </li>
          ))}
        </ol>
      )}
      <Link href="/notifications" className="inline-block text-sm font-medium text-brand-700 hover:underline">
        {d.allNotifications}
      </Link>
    </Card>
  );
}
