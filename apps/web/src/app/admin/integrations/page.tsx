import type { Metadata } from 'next';
import { Suspense } from 'react';
import { IntegrationsView } from '@/components/admin/IntegrationsView';
import { MESSAGES } from '@/lib/i18n/messages';
import { localizedTitle, serverLocale } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('integrations');
}

export default async function IntegrationsPage() {
  const t = MESSAGES[await serverLocale()];
  // Google sends the administrator back here with ?googleMeet=<result> (search params), so it renders inside Suspense.
  return (
    <Suspense
      fallback={
        <p role="status" className="text-sm text-slate-600">
          {t.common.loading}
        </p>
      }
    >
      <IntegrationsView />
    </Suspense>
  );
}
