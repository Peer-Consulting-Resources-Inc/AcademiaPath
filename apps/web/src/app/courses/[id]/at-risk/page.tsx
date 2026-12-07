import type { Metadata } from 'next';
import { localizedTitle } from '@/lib/i18n/server';
import { AtRiskView } from '@/components/progress/AtRiskView';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('atRisk');
}

export default async function AtRiskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AtRiskView courseId={id} />;
}
