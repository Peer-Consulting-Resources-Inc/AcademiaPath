'use client';

import { useState, type ChangeEvent, type FormEvent } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { RequireAuth } from '@/components/session/RequireAuth';
import { Alert } from '@/components/ui/Alert';
import { Badge, type BadgeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { FileInput } from '@/components/ui/FileInput';
import { ScrollRegion } from '@/components/ui/ScrollRegion';
import { SelectField } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { tableClasses } from '@/components/ui/table';
import { api } from '@/lib/api/endpoints';
import { decodeCsvBytes, type CsvEncoding } from '@/lib/csv/decode';
import type { EnrollmentImportResult, EnrollmentImportRow } from '@/lib/api/types';
import { courseLabel, useAllCourses, useUserAction } from './userShared';

const MAX_CSV_CHARACTERS = 200_000;
const OUTCOME_TONE: Record<EnrollmentImportRow['outcome'], BadgeTone> = { enroll: 'success', create_account: 'brand', unchanged: 'neutral', error: 'warning' };

/**
 * AP-ENROLL-02 bulk student onboarding (administrators): a CSV file or pasted rows → a preview of each row's action
 * and problems → apply (all or nothing) → a summary and, when links were issued, a one-time download of them. The API
 * decides everything; the links file is the API's own (formula-escaped) CSV, kept only in this page's memory.
 */
export function EnrollmentImport() {
  return <RequireAuth role="administrator">{() => <ImportContent />}</RequireAuth>;
}

function ImportContent() {
  const { t } = useLocale();
  const u = t.users;
  const { courses } = useAllCourses();
  const previewAction = useUserAction();
  const applyAction = useUserAction();
  const [courseId, setCourseId] = useState('');
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [report, setReport] = useState<{ courseId: string; csv: string; result: EnrollmentImportResult; encoding: CsvEncoding } | null>(null);
  /** AP-FIX-02: how the chosen file was read (plain "CSV" from Spanish-locale Excel is Windows-1252). */
  const [encoding, setEncoding] = useState<CsvEncoding>('utf-8');

  const chooseFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const decoded = decodeCsvBytes(await file.arrayBuffer());
    setEncoding(decoded.encoding);
    setCsv(decoded.text.slice(0, MAX_CSV_CHARACTERS));
  };

  const preview = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!courseId || !csv.trim()) return;
    applyAction.clear();
    const result = await previewAction.run((csrf) => api.importEnrollments(courseId, csv, { apply: false }, csrf));
    setReport(result ? { courseId, csv, result, encoding } : null);
  };

  const apply = async () => {
    if (!report) return;
    const result = await applyAction.run(
      (csrf) => api.importEnrollments(report.courseId, report.csv, { apply: true, identityConfirmed: confirmed }, csrf),
      (value) => u.applied(value.summary.enroll + value.summary.createAccount, value.summary.createAccount),
    );
    if (result) setReport({ ...report, result });
  };

  const download = () => {
    const links = report?.result.activationLinks;
    if (!links) return;
    const url = URL.createObjectURL(new Blob([links.csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = links.filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const stale = report !== null && (report.courseId !== courseId || report.csv !== csv);
  const result = report?.result;
  const summary = result?.summary;
  const creating = (summary?.createAccount ?? 0) > 0;
  const needsConfirmation = result?.delivery === 'administrator_handoff' && creating && !result.applied;
  const canApply =
    report !== null && !stale && !result!.applied && summary!.errors === 0 && summary!.enroll + summary!.createAccount > 0 && (!needsConfirmation || confirmed);
  const outcomeLabel = (outcome: EnrollmentImportRow['outcome']) =>
    outcome === 'error'
      ? u.outcomeError
      : outcome === 'unchanged'
        ? u.outcomeUnchanged
        : outcome === 'create_account'
          ? result?.applied
            ? u.outcomeCreatedAccount
            : u.outcomeCreateAccount
          : result?.applied
            ? u.outcomeEnrolled
            : u.outcomeEnroll;
  const deliveryNote = result?.delivery === 'disabled' ? u.deliveryDisabled : result?.delivery === 'local_link' ? u.deliveryLocal : u.deliveryHandoff;

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumbs={[
          { label: t.nav.adminOverview, href: '/admin' },
          { label: u.title, href: '/admin/users' },
          { label: u.importTitle },
        ]}
        breadcrumbLabel={t.common.breadcrumb}
        title={u.importTitle}
        description={u.importIntro}
      />
      <Card>
        <form noValidate onSubmit={preview} className="space-y-4">
          <SelectField
            id="import-course"
            label={u.course}
            value={courseId}
            onChange={(e) => setCourseId(e.target.value)}
            options={[
              { value: '', label: u.selectCourse },
              ...(courses.status === 'ready' ? courses.items.map((course) => ({ value: course.id, label: courseLabel(course) })) : []),
            ]}
          />
          <div>
            <label htmlFor="import-file" className="block text-sm font-medium text-slate-800">
              {u.csvFile}
            </label>
            <FileInput id="import-file" accept=".csv,text/csv" selectedName={fileName} aria-describedby="import-file-hint" onChange={(e) => void chooseFile(e)} className="mt-1" />
            <p id="import-file-hint" className="mt-1 text-xs text-slate-500">
              {u.csvFileHint}
            </p>
          </div>
          <div>
            <label htmlFor="import-csv" className="block text-sm font-medium text-slate-800">
              {u.csvLabel}
            </label>
            <textarea
              id="import-csv"
              rows={8}
              value={csv}
              maxLength={MAX_CSV_CHARACTERS}
              spellCheck={false}
              aria-describedby="import-csv-hint"
              onChange={(e) => setCsv(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 shadow-sm"
              placeholder={'email;given_name;family_name;preferred_language\nana.quispe@academiapath.example;Ana;Quispe;es'}
            />
            <p id="import-csv-hint" className="mt-1 text-xs text-slate-500">
              {u.csvHint}
            </p>
          </div>
          {previewAction.result ? <Alert tone={previewAction.result.tone}>{previewAction.result.message}</Alert> : null}
          <div className="flex justify-end">
            <Button type="submit" variant="secondary" disabled={previewAction.pending || !courseId || !csv.trim()}>
              {previewAction.pending ? u.previewing : u.preview}
            </Button>
          </div>
        </form>
      </Card>

      {report && result && summary ? (
        <Card as="section" aria-labelledby="import-report-heading" className="space-y-4" data-import-report={result.applied ? 'applied' : 'preview'}>
          <h2 id="import-report-heading" className="text-lg font-semibold text-brand-600" aria-live="polite">
            {u.previewSummary(summary.enroll, summary.createAccount, summary.unchanged, summary.errors)}
          </h2>
          {report.encoding === 'windows-1252' ? (
            <div data-encoding-notice>
              <Alert tone="info">{u.readAsWindows1252}</Alert>
            </div>
          ) : null}
          {stale ? <Alert tone="info">{u.previewStale}</Alert> : null}
          {!result.applied && summary.errors > 0 ? <Alert tone="error">{u.fixErrors}</Alert> : null}
          {!result.applied && summary.errors === 0 && summary.enroll + summary.createAccount === 0 ? <Alert tone="info">{u.nothingToApply}</Alert> : null}
          {creating ? <p className="text-sm text-slate-700">{deliveryNote}</p> : null}
          <ScrollRegion label={u.previewSummary(summary.enroll, summary.createAccount, summary.unchanged, summary.errors)} className={tableClasses.wrapper}>
            <table className={tableClasses.table}>
              <thead className={tableClasses.head}>
                <tr>
                  <th scope="col" className={tableClasses.th}>{u.line}</th>
                  <th scope="col" className={tableClasses.th}>{u.email}</th>
                  <th scope="col" className={tableClasses.th}>{u.name}</th>
                  <th scope="col" className={tableClasses.th}>{u.outcome}</th>
                  <th scope="col" className={tableClasses.th}>{u.problem}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {result.rows.map((row) => (
                  <tr key={row.line} className={tableClasses.row} data-import-row={row.line} data-import-outcome={row.outcome}>
                    <td className={tableClasses.td}>{row.line}</td>
                    <td className={`${tableClasses.td} break-all`}>{row.email || '—'}</td>
                    <td className={tableClasses.td}>{[row.givenName, row.familyName].filter(Boolean).join(' ') || '—'}</td>
                    <td className={tableClasses.td}>
                      <Badge tone={OUTCOME_TONE[row.outcome]} wrap>
                        {outcomeLabel(row.outcome)}
                      </Badge>
                    </td>
                    <td className={tableClasses.td}>
                      {row.errorCode ? (
                        <div className="text-sm text-red-700">
                          {u.importErrors[row.errorCode] ?? row.errorCode}
                          {row.errorField ? <span className="block text-xs text-slate-600">{u.inColumn(row.errorField)}</span> : null}
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollRegion>
          {needsConfirmation ? (
            <label className="flex items-start gap-2 text-sm text-slate-800">
              <input type="checkbox" className="mt-1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              <span>{u.confirmIdentities}</span>
            </label>
          ) : null}
          {applyAction.result ? <Alert tone={applyAction.result.tone}>{applyAction.result.message}</Alert> : null}
          {result.applied && result.invitations && result.invitations.notIssued > 0 ? <p className="text-sm text-slate-700">{u.linksNotIssued(result.invitations.notIssued)}</p> : null}
          {result.applied && result.activationLinks ? (
            <section aria-labelledby="activation-links-heading" className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4" data-activation-links>
              <h3 id="activation-links-heading" className="font-semibold text-amber-900">
                {u.linksTitle}
              </h3>
              <p className="text-sm text-amber-900">{u.linksCount(result.activationLinks.count)}</p>
              <p className="text-sm text-amber-900">{u.linksWarning}</p>
              <Button onClick={download}>{u.downloadLinks}</Button>
            </section>
          ) : null}
          {!result.applied ? (
            <div className="flex justify-end">
              <Button disabled={!canApply || applyAction.pending} onClick={() => void apply()}>
                {applyAction.pending ? u.applying : u.apply}
              </Button>
            </div>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
