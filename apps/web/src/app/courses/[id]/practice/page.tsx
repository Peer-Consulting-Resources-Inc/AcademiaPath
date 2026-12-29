import type { Metadata } from 'next';
import { CourseStudyPage } from '@/components/courses/CourseStudyPages';
import { localizedTitle } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('coursePractice');
}

export default async function CoursePracticePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CourseStudyPage courseId={id} page="practice" />;
}
