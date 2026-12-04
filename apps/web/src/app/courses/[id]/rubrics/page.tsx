import type { Metadata } from 'next';
import { localizedTitle } from '@/lib/i18n/server';
import { CourseRubricsView } from '@/components/assignments/RubricTemplateLibrary';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('rubricTemplates');
}

export default async function CourseRubricsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CourseRubricsView courseId={id} />;
}
