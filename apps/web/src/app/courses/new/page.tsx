import type { Metadata } from 'next';
import { NewCourse } from '@/components/courses/NewCourse';
import { localizedTitle } from '@/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return localizedTitle('newCourse');
}

type Query = { program?: string | string[]; subject?: string | string[] };
const one = (value: string | string[] | undefined) => (typeof value === 'string' ? value : null);

export default async function NewCoursePage({ searchParams }: { searchParams: Promise<Query> }) {
  const { program, subject } = await searchParams;
  return <NewCourse initialProgram={one(program)} initialSubject={one(subject)} />;
}
