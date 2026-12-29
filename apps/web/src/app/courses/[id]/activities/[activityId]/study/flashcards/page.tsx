import type { Metadata } from 'next';
import { FlashcardsView } from '@/components/study/FlashcardsView';
import { localizedTitle } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('studyFlashcards');
}

export default async function StudyFlashcardsPage({ params }: { params: Promise<{ id: string; activityId: string }> }) {
  const { id, activityId } = await params;
  return <FlashcardsView courseId={id} activityId={activityId} />;
}
