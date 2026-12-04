import type { Metadata } from 'next';
import { localizedTitle } from '@/lib/i18n/server';
import { SharedRubricsView } from '@/components/assignments/RubricTemplateLibrary';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('sharedRubrics');
}

export default function SharedRubricsPage() {
  return <SharedRubricsView />;
}
