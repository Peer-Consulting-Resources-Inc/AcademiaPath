import type { Metadata } from 'next';
import { MockExamView } from '@/components/study/MockExamView';
import { localizedTitle } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('studyExam');
}

export default async function StudyExamPage({ params }: { params: Promise<{ id: string; activityId: string }> }) {
  const { id, activityId } = await params;
  return <MockExamView courseId={id} activityId={activityId} />;
}
