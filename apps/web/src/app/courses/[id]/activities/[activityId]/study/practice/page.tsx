import type { Metadata } from 'next';
import { PracticeView } from '@/components/study/PracticeView';
import { localizedTitle } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('studyPractice');
}

export default async function StudyPracticePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; activityId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, activityId } = await params;
  const query = await searchParams;
  // A document is one module: naming any module opens its questions.
  const open = typeof query.module === 'string' && /^m\d{1,2}$/.test(query.module);
  const testId = typeof query.test === 'string' && /^m\d{1,2}-pt\d{1,2}$/.test(query.test) ? query.test : null;
  return <PracticeView courseId={id} activityId={activityId} open={open} testId={testId} />;
}
