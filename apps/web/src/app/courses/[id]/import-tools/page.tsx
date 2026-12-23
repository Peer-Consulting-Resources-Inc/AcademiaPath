import type { Metadata } from 'next';
import { localizedTitle } from '@/lib/i18n/server';
import { ImportTools } from '@/components/courses/ImportTools';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('importTools');
}

export default async function ImportToolsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ImportTools courseId={id} />;
}
