import type { Metadata } from 'next';
import { localizedTitle } from '@/lib/i18n/server';
import { CourseDetail } from '@/components/courses/CourseDetail';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('course');
}

type Query = { view?: string | string[]; tab?: string | string[] };

export default async function CoursePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Query> }) {
  const [{ id }, { view, tab }] = await Promise.all([params, searchParams]);
  return <CourseDetail courseId={id} studentView={view === 'student'} tab={typeof tab === 'string' ? tab : null} />;
}
