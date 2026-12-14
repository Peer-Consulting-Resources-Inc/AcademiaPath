import type { Metadata } from 'next';
import { Plus_Jakarta_Sans } from 'next/font/google';
import type { CSSProperties } from 'react';
import { StudyReader } from '@/components/study/StudyReader';
import { localizedTitle } from '@/lib/i18n/server';

/**
 * AP-STUDY-02: the reader's variable font. next/font downloads it when the app is built and serves it from this app:
 * readers' browsers never contact Google. Only the reader uses it; the rest of the app keeps the system font stack.
 */
const readerFont = Plus_Jakarta_Sans({ subsets: ['latin', 'latin-ext'], display: 'swap', variable: '--font-reader' });
const fontStyle = { '--font-sans': 'var(--font-reader), ui-sans-serif, system-ui, sans-serif' } as CSSProperties;

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('studyReader');
}

export default async function StudyReaderPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; activityId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, activityId } = await params;
  const query = await searchParams;
  const section = typeof query.section === 'string' && /^m\d{1,2}s\d{1,2}$/.test(query.section) ? query.section : null;
  const segment = typeof query.segment === 'string' && /^\d{1,6}$/.test(query.segment) ? Number(query.segment) : null;
  return (
    <div className={`${readerFont.variable} font-sans`} style={fontStyle}>
      <StudyReader courseId={id} activityId={activityId} version={query.version === 'working' ? 'working' : 'approved'} initialSection={section} initialSegment={segment} />
    </div>
  );
}
