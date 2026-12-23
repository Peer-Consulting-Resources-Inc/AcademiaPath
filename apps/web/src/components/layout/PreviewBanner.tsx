'use client';

import Link from 'next/link';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useStudentPreview } from './studentPreview';

/** AP-UX-01: a slim line above a page the course team previews as a student, with the way back to its own view. */
export function PreviewBanner() {
  const { t } = useLocale();
  const preview = useStudentPreview();
  if (!preview) return null;
  const h = t.courseHome;
  return (
    <div role="region" aria-label={h.previewLabel} data-student-preview className="mb-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg border border-gold-300 bg-gold-100 px-4 py-2 text-sm text-slate-800">
      <p>
        <strong className="font-semibold">{h.previewLabel}</strong> · {h.previewNotice}
      </p>
      <Link href={preview.backHref} className="font-semibold text-brand-700 underline">
        {h.previewBack}
      </Link>
    </div>
  );
}
