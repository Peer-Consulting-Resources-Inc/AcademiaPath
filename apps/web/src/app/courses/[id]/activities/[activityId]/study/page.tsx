import type { Metadata } from 'next';
import { StudyReader } from '@/components/study/StudyReader';
import { localizedTitle } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('studyReader');
}

export default async function StudyReaderPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; activityId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, activityId } = await params;
  const query = await searchParams;
  const section = typeof query.section === 'string' && /^m\d{1,2}s\d{1,2}$/.test(query.section) ? query.section : null;
  const segment = typeof query.segment === 'string' && /^\d{1,6}$/.test(query.segment) ? Number(query.segment) : null;
  return <StudyReader courseId={id} activityId={activityId} version={query.version === 'working' ? 'working' : 'approved'} initialSection={section} initialSegment={segment} />;
}
