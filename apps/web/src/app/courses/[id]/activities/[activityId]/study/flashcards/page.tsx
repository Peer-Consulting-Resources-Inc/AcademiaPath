import type { Metadata } from 'next';
import { FlashcardsView } from '@/components/study/FlashcardsView';
import { localizedTitle } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('studyFlashcards');
}

export default async function StudyFlashcardsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; activityId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, activityId } = await params;
  const query = await searchParams;
  const moduleId = typeof query.module === 'string' && /^m\d{1,2}$/.test(query.module) ? query.module : null;
  return <FlashcardsView courseId={id} activityId={activityId} initialModule={moduleId} />;
}
