import type { Metadata } from 'next';
import { localizedTitle } from '@/lib/i18n/server';
import { CourseRecordingPlayerView } from '@/components/communications/CourseRecordingPlayerView';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('classRecording');
}

export default async function CourseRecordingPage({ params }: { params: Promise<{ id: string; recordingId: string }> }) {
  const { id, recordingId } = await params;
  return <CourseRecordingPlayerView courseId={id} recordingId={recordingId} />;
}
