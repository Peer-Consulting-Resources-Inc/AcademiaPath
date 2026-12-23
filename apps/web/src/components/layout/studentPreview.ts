'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { contentAbilities } from '@/components/content/contentDisplay';
import { useSession } from '@/components/session/SessionProvider';
import { useWorkspace } from '@/components/session/WorkspaceProvider';
import { currentCourseId } from './navigation';

/** Whether the page was opened as a student sees it (`?view=student`); links on it keep that view. */
export const useStudentView = () => useSearchParams().get('view') === 'student';

/**
 * AP-UX-01: the course a team member is previewing as a student, and the same page in the team's view; null for
 * students and everywhere else. It only shapes what is shown: the API decides what each person may read.
 */
export function useStudentPreview(): { courseId: string; backHref: string } | null {
  const pathname = usePathname();
  const params = useSearchParams();
  const studentView = useStudentView();
  const { session } = useSession();
  const { roleByCourse } = useWorkspace();
  const courseId = currentCourseId(pathname);
  if (!studentView || !courseId || session.status !== 'authenticated') return null;
  if (!contentAbilities(session.user, roleByCourse.get(courseId) ?? null).viewUnapproved) return null;
  const rest = new URLSearchParams(params);
  rest.delete('view');
  // The course home's tabs exist only in the student's view.
  if (pathname === `/courses/${courseId}`) rest.delete('tab');
  const query = rest.toString();
  return { courseId, backHref: query ? `${pathname}?${query}` : pathname };
}
