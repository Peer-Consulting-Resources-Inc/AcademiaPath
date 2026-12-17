import type { Metadata } from 'next';
import { StudyPacksAdminView } from '@/components/admin/StudyPacksAdminView';
import { localizedTitle } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('studyPacksAdmin');
}

export default function StudyPacksAdminPage() {
  return <StudyPacksAdminView />;
}
