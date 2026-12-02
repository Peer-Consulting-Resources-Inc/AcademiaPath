import type { Metadata } from 'next';
import { localizedTitle } from '@/lib/i18n/server';
import { NotificationPreferencesView } from '@/components/messaging/NotificationPreferencesView';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('notificationPreferences');
}

export default function NotificationPreferencesPage() {
  return <NotificationPreferencesView />;
}
