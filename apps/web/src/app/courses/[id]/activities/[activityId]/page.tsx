import type { Metadata } from 'next';
import { localizedTitle } from '@/lib/i18n/server';
import { LessonView } from '@/components/content/LessonView';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('content');
}

type Props = { params: Promise<{ id: string; activityId: string }>; searchParams: Promise<{ view?: string | string[] }> };

export default async function LessonPage({ params, searchParams }: Props) {
  const [{ id, activityId }, { view }] = await Promise.all([params, searchParams]);
  return <LessonView key={activityId} courseId={id} activityId={activityId} studentView={view === 'student'} />;
}
