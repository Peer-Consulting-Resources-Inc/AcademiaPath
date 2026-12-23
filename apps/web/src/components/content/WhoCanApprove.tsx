'use client';

import { useEffect, useId, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { CourseReviewers } from '@/lib/api/types';

const SHOWN = 5;

/**
 * AP-UX-01: whoever submitted content cannot approve it, so this names the people who can: the course's reviewers, then
 * administrators. The API leaves out the caller and people who cannot sign in. If the list fails to load, the review
 * panel works without it.
 */
export function WhoCanApprove({ courseId }: { courseId: string }) {
  const { t } = useLocale();
  const r = t.content.review;
  const labelId = useId();
  const { handleUnauthorized } = useSession();
  const [people, setPeople] = useState<CourseReviewers | null>(null);
  useEffect(() => {
    let active = true;
    api.courseReviewers(courseId).then(
      (list) => active && setPeople(list),
      (error: unknown) => {
        if (isApiError(error, 401)) handleUnauthorized();
      },
    );
    return () => {
      active = false;
    };
  }, [courseId, handleUnauthorized]);
  if (!people) return null;
  if (!people.reviewers.length) return <p className="text-sm text-slate-700">{r.nobodyCanApprove}</p>;
  const shown = people.reviewers.slice(0, SHOWN);
  return (
    <div className="text-sm text-slate-700" data-who-can-approve>
      <p className="font-medium text-slate-900" id={labelId}>
        {r.whoCanApprove}
      </p>
      <ul aria-labelledby={labelId} className="mt-1 list-disc space-y-0.5 pl-5">
        {shown.map((person, index) => (
          <li key={index}>
            {person.givenName} {person.familyName} <span className="text-slate-500">({r.approverAs[person.as]})</span>
          </li>
        ))}
        {people.hasMore || people.reviewers.length > shown.length ? <li>{r.moreApprovers}</li> : null}
      </ul>
    </div>
  );
}
