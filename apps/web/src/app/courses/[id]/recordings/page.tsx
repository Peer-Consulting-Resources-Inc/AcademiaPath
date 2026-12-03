import type { Metadata } from 'next';
import { localizedTitle } from '@/lib/i18n/server';
import { CourseRecordingsView } from '@/components/communications/CourseRecordingsView';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('classRecordings');
}

export default async function CourseRecordingsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CourseRecordingsView courseId={id} />;
}
