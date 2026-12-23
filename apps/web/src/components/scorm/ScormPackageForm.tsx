'use client';

import Link from 'next/link';
import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useLocalizedState } from '@/components/i18n/useLocalizedState';
import { useSession } from '@/components/session/SessionProvider';
import { describeApiError } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { SelectField, TextField } from '@/components/ui/Field';
import { FileInput } from '@/components/ui/FileInput';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { Activity, ScormGradingMethod } from '@/lib/api/types';
import type { Messages } from '@/lib/i18n/messages';

/** Mirrors the API's 25 MB limit (the API enforces it; this only saves a pointless upload). */
const MAX_BYTES = 25 * 1024 * 1024;
const GRADING: readonly ScormGradingMethod[] = ['best', 'last', 'none'];
export const scormGradingOptions = (t: Messages) => GRADING.map((value) => ({ value, label: t.scormPlayback.add.gradingOptions[value] }));

/** Chooses and sends one package. The API checks it like the inspection does and answers with every problem it found. */
function usePackageUpload(send: (file: File, csrf: string) => Promise<Activity>, onSaved: (activity: Activity) => Promise<void> | void) {
  const { getCsrfToken, handleUnauthorized } = useSession();
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useLocalizedState<string | undefined>(undefined);
  const [failure, setFailure] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const choose = (next: File | null) => {
    setFile(next);
    setFileError(undefined);
    setFailure(null);
  };
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFailure(null);
    if (!file) return setFileError((m) => m.scormPlayback.add.chooseFile);
    if (!/\.zip$/i.test(file.name)) return setFileError((m) => m.scorm.onlyZip);
    if (file.size > MAX_BYTES) return setFileError((m) => m.scorm.tooLarge);
    setPending(true);
    try {
      const saved = await send(file, await getCsrfToken());
      choose(null);
      if (input.current) input.current.value = '';
      await onSaved(saved);
    } catch (error) {
      if (isApiError(error, 401)) handleUnauthorized();
      setFailure(error);
    } finally {
      setPending(false);
    }
  };
  return { file, fileError, failure, pending, input, choose, submit };
}

function PackageField({ id, input, file, error, onChoose }: { id: string; input: RefObject<HTMLInputElement | null>; file: File | null; error: string | undefined; onChoose: (file: File | null) => void }) {
  const { t } = useLocale();
  const a = t.scormPlayback.add;
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-slate-800">
        {a.file}
      </label>
      <FileInput
        ref={input}
        id={id}
        accept=".zip,application/zip,application/x-zip-compressed"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`}
        selectedName={file?.name ?? null}
        onChange={(event) => onChoose(event.target.files?.[0] ?? null)}
      />
      <p id={`${id}-hint`} className="mt-1 text-xs text-slate-500">
        {a.fileHint}
      </p>
      {error ? (
        <p id={`${id}-error`} className="mt-1 text-sm text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function UploadFailure({ courseId, failure }: { courseId: string; failure: unknown }) {
  const { t, locale } = useLocale();
  if (!failure) return null;
  const issues: Record<string, string | undefined> = t.scorm.issues;
  const problems = isApiError(failure) && failure.code === 'SCORM_PACKAGE_INVALID' ? failure.errors.flatMap(({ code }) => issues[code] ?? []) : [];
  return (
    <Alert tone="error">
      <span className="block">{isApiError(failure, 413) ? t.scorm.tooLarge : isApiError(failure, 415) ? t.scorm.onlyZip : describeApiError(failure, locale)}</span>
      {problems.length ? (
        <>
          <span className="mt-2 block font-medium">{t.scormPlayback.add.problems}</span>
          <ul className="mt-1 list-disc pl-5" data-scorm-problems>
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
          <Link href={`/courses/${courseId}/scorm-inspection`} className="mt-2 inline-block font-medium underline">
            {t.scormPlayback.add.inspectLink}
          </Link>
        </>
      ) : null}
    </Alert>
  );
}

/** AP-SCORM-02: adds a package to a section as a draft activity. */
export function ScormPackageForm({ courseId, sectionId, sectionTitle, onAdded, onCancel }: { courseId: string; sectionId: string; sectionTitle: string; onAdded: (activity: Activity) => Promise<void>; onCancel: () => void }) {
  const { t } = useLocale();
  const a = t.scormPlayback.add;
  const [title, setTitle] = useState('');
  const [gradingMethod, setGradingMethod] = useState<ScormGradingMethod>('best');
  const upload = usePackageUpload((file, csrf) => api.addScormPackage(courseId, sectionId, file, { title, gradingMethod }, csrf), onAdded);
  return (
    <form noValidate onSubmit={upload.submit} aria-label={a.heading(sectionTitle)} className="space-y-4 rounded-lg border border-slate-200 bg-slate-50 p-4" data-scorm-add>
      <h4 className="text-sm font-semibold text-slate-900">{a.heading(sectionTitle)}</h4>
      <PackageField id={`scorm-file-${sectionId}`} input={upload.input} file={upload.file} error={upload.fileError} onChoose={upload.choose} />
      <TextField id={`scorm-title-${sectionId}`} label={a.title} hint={a.titleHint} value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} />
      <SelectField
        id={`scorm-grading-${sectionId}`}
        label={a.grading}
        hint={a.gradingHint}
        value={gradingMethod}
        onChange={(event) => setGradingMethod(event.target.value as ScormGradingMethod)}
        options={scormGradingOptions(t)}
      />
      <p className="text-xs text-slate-600">{a.sequencingNote}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={upload.pending}>
          {a.submit}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={upload.pending}>
          {t.common.cancel}
        </Button>
        {upload.pending ? (
          <p role="status" className="text-sm text-slate-600">
            {a.uploading}
          </p>
        ) : null}
      </div>
      <UploadFailure courseId={courseId} failure={upload.failure} />
    </form>
  );
}

/** AP-SCORM-02: the title and how the package is graded; its file is replaced separately. */
export function ScormSettingsForm({
  activity,
  gradingMethod: initial,
  submitLabel,
  pending,
  onSave,
  onCancel,
}: {
  activity: Activity;
  gradingMethod: ScormGradingMethod;
  submitLabel: string;
  pending: boolean;
  onSave: (value: { title: string; gradingMethod: ScormGradingMethod }) => Promise<boolean>;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  const a = t.scormPlayback.add;
  const [title, setTitle] = useState(activity.title);
  const [gradingMethod, setGradingMethod] = useState(initial);
  const [error, setError] = useLocalizedState<string | undefined>(undefined);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!title.trim()) return setError((m) => m.errors.enterTitle);
    setError(undefined);
    await onSave({ title: title.trim(), gradingMethod });
  };
  return (
    <form noValidate onSubmit={submit} className="space-y-4" data-scorm-settings>
      <TextField id="edit-title" label={t.content.form.title} value={title} maxLength={200} error={error} required onChange={(event) => setTitle(event.target.value)} />
      <SelectField
        id="edit-scorm-grading"
        label={a.grading}
        hint={a.gradingHint}
        value={gradingMethod}
        onChange={(event) => setGradingMethod(event.target.value as ScormGradingMethod)}
        options={scormGradingOptions(t)}
      />
      <p className="text-xs text-slate-600">{a.sequencingNote}</p>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? t.content.form.saving : submitLabel}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={pending}>
          {t.common.cancel}
        </Button>
      </div>
    </form>
  );
}

/** AP-SCORM-02: replaces the package of an activity's working version; it goes through review like any other change. */
export function ScormReplacePanel({ courseId, activityId, onReplaced }: { courseId: string; activityId: string; onReplaced: (activity: Activity) => void }) {
  const { t } = useLocale();
  const r = t.scormPlayback.replace;
  const [done, setDone] = useState(false);
  const upload = usePackageUpload(
    (file, csrf) => {
      setDone(false);
      return api.replaceScormPackage(courseId, activityId, file, csrf);
    },
    (activity) => {
      setDone(true);
      onReplaced(activity);
    },
  );
  return (
    <Card as="section" aria-labelledby="scorm-replace-heading" className="space-y-4" data-scorm-replace>
      <h2 id="scorm-replace-heading" className="text-lg font-semibold text-brand-600">
        {r.heading}
      </h2>
      <p className="text-sm text-slate-600">{r.intro}</p>
      <form noValidate onSubmit={upload.submit} className="space-y-4">
        <PackageField id="scorm-replace-file" input={upload.input} file={upload.file} error={upload.fileError} onChoose={upload.choose} />
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="secondary" disabled={upload.pending}>
            {r.submit}
          </Button>
          {upload.pending ? (
            <p role="status" className="text-sm text-slate-600">
              {t.scormPlayback.add.uploading}
            </p>
          ) : null}
        </div>
      </form>
      <UploadFailure courseId={courseId} failure={upload.failure} />
      {done ? <Alert tone="success">{r.done}</Alert> : null}
    </Card>
  );
}
