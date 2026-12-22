import type { Metadata } from 'next';
import { MeetingAccountView } from '@/components/meetings/MeetingAccountView';
import { localizedTitle } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('meetingAccount');
}

export default function MeetingAccountPage() {
  return <MeetingAccountView />;
}
