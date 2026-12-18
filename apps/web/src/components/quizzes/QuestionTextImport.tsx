'use client';

import { useState, type ChangeEvent, type FormEvent } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useCsrfAction } from '@/components/session/useCsrfAction';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { FileInput } from '@/components/ui/FileInput';
import { SelectField } from '@/components/ui/Field';
import { api } from '@/lib/api/endpoints';
import type { QuestionTextImport as ImportFormat, QuestionTextImportResult } from '@/lib/api/types';
import { decodeCsvBytes, type CsvEncoding } from '@/lib/csv/decode';

type Format = ImportFormat['format'];
const MAX_BYTES = 1024 * 1024;

/**
 * AP-QUIZ-02: import questions from Aiken text or CSV into this quiz's working copy. The browser only reads the file
 * (UTF-8, or Windows-1252 with a notice, as in AP-FIX-02) and shows what the API returns: the API parses, validates,
 * checks permissions and stores the questions all-or-nothing. The preview (with answer keys) is staff-only, like the
 * question bank above it. AP-STUDY-07B: `send` imports elsewhere (a study pack draft) with the same preview → apply.
 */
export function QuestionTextImport({
  courseId,
  quizId,
  send,
  hint,
  onImported,
}: {
  courseId: string;
  quizId?: string;
  send?: (body: ImportFormat, csrfToken: string) => Promise<QuestionTextImportResult>;
  /** Replaces the default hint (what the questions go into). */
  hint?: string;
  onImported: () => Promise<void>;
}) {
  const importText = (body: ImportFormat, csrf: string) => (send ? send(body, csrf) : api.importQuizQuestionsFromText(courseId, quizId!, body, csrf));
  const { t } = useLocale();
  const m = t.questionImport;
  const previewAction = useCsrfAction();
  const applyAction = useCsrfAction();
  const [format, setFormat] = useState<Format>('aiken');
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [encoding, setEncoding] = useState<CsvEncoding>('utf-8');
  const [fileError, setFileError] = useState(false);
  const [report, setReport] = useState<{ text: string; format: Format; encoding: CsvEncoding; result: QuestionTextImportResult } | null>(null);

  const chooseFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setReport(null);
    if (file.size > MAX_BYTES) {
      setText('');
      setFileError(true);
      return;
    }
    setFileError(false);
    const decoded = decodeCsvBytes(await file.arrayBuffer());
    setEncoding(decoded.encoding);
    setText(decoded.text);
    if (/\.csv$/i.test(file.name)) setFormat('csv');
    else if (/\.txt$/i.test(file.name)) setFormat('aiken');
  };

  const tooLarge = fileError || new TextEncoder().encode(text).length > MAX_BYTES;

  const preview = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!text.trim() || tooLarge) return;
    applyAction.clearResult();
    const sent = { text, format, encoding: fileName ? encoding : ('utf-8' as CsvEncoding) };
    const result = await previewAction.run((csrf) => importText({ mode: 'preview', format: sent.format, text: sent.text }, csrf));
    setReport(result ? { ...sent, result } : null);
  };

  const apply = async () => {
    if (!report) return;
    const result = await applyAction.run(
      (csrf) => importText({ mode: 'apply', format: report.format, text: report.text }, csrf),
      (value) => m.applied(value.summary.valid),
    );
    if (result) {
      setReport(null);
      setText('');
      setFileName(null);
      setEncoding('utf-8');
      await onImported();
    }
  };

  const result = report?.result;
  // True/false options are stored as the system's True and False, shown in the interface language (as in the bank).
  const optionText = (type: string | null, text: string) =>
    type === 'true_false' ? (/^(true|verdadero)$/i.test(text.trim()) ? t.quiz.form.trueLabel : t.quiz.form.falseLabel) : text;
  const stale = report !== null && (report.text !== text || report.format !== format);
  const hasErrors = result ? result.fileErrors.length > 0 || result.summary.withErrors > 0 : false;
  const overLimit = result ? result.existingQuestions + result.summary.valid > result.questionLimit : false;
  const canApply = result && !hasErrors && !overLimit && !stale && result.summary.valid > 0;

  return (
    <section aria-labelledby="text-import-heading" className="space-y-3 border-t border-slate-200 pt-4">
      <h3 id="text-import-heading" className="font-semibold text-slate-900">
        {m.heading}
      </h3>
      <p className="text-sm text-slate-600">{hint ?? m.hint}</p>
      <details className="rounded-lg border border-slate-200 p-3 text-sm text-slate-700">
        <summary className="cursor-pointer font-medium text-slate-900">{m.help}</summary>
        <div className="mt-2 space-y-3">
          {(['aiken', 'csv'] as const).map((f) => (
            <div key={f} className="space-y-1">
              <p>{f === 'aiken' ? m.aikenHelp : m.csvHelp}</p>
              <pre aria-label={m.exampleLabel(m.formats[f])} className="overflow-x-auto rounded bg-slate-50 p-2 font-mono text-xs whitespace-pre text-slate-800">
                {f === 'aiken' ? m.aikenExample : m.csvExample}
              </pre>
            </div>
          ))}
        </div>
      </details>
      <form noValidate onSubmit={preview} className="space-y-3">
        <SelectField
          id="text-import-format"
          label={m.format}
          value={format}
          onChange={(event) => setFormat(event.target.value as Format)}
          options={(['aiken', 'csv'] as const).map((f) => ({ value: f, label: m.formats[f] }))}
        />
        <div>
          <label htmlFor="text-import-file" className="block text-sm font-medium text-slate-800">
            {m.file}
          </label>
          <FileInput
            id="text-import-file"
            accept=".txt,.csv,text/plain,text/csv"
            selectedName={fileName}
            aria-describedby="text-import-file-hint"
            onChange={(event) => void chooseFile(event)}
          />
          <p id="text-import-file-hint" className="mt-1 text-xs text-slate-500">
            {m.fileHint}
          </p>
        </div>
        <div>
          <label htmlFor="text-import-text" className="block text-sm font-medium text-slate-800">
            {m.text}
          </label>
          <textarea
            id="text-import-text"
            rows={10}
            value={text}
            spellCheck={false}
            aria-describedby="text-import-text-hint"
            onChange={(event) => {
              setText(event.target.value);
              setFileError(false);
            }}
            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 shadow-sm"
            placeholder={format === 'aiken' ? m.aikenExample : m.csvExample}
          />
          <p id="text-import-text-hint" className="mt-1 text-xs text-slate-500">
            {m.textHint}
          </p>
        </div>
        {tooLarge ? <Alert tone="error">{m.tooLarge}</Alert> : null}
        {previewAction.result ? <Alert tone={previewAction.result.tone}>{previewAction.result.message}</Alert> : null}
        <div className="flex justify-end">
          <Button type="submit" variant="secondary" disabled={previewAction.pending || !text.trim() || tooLarge}>
            {previewAction.pending ? m.previewing : m.preview}
          </Button>
        </div>
      </form>
      {applyAction.result ? <Alert tone={applyAction.result.tone}>{applyAction.result.message}</Alert> : null}
      {report && result ? (
        <div className="space-y-3" data-question-import-report>
          <p className="font-medium text-slate-900" aria-live="polite">
            {m.summary(result.summary.total, result.summary.valid, result.summary.withErrors)}
          </p>
          {report.encoding === 'windows-1252' ? (
            <div data-encoding-notice>
              <Alert tone="info">{m.readAsWindows1252}</Alert>
            </div>
          ) : null}
          {stale ? <Alert tone="info">{m.stale}</Alert> : null}
          {hasErrors ? <Alert tone="error">{m.fixErrors}</Alert> : null}
          {overLimit ? <Alert tone="error">{m.overLimit(result.existingQuestions, result.summary.valid, result.questionLimit)}</Alert> : null}
          {result.fileErrors.length ? (
            <div>
              <p className="text-sm font-medium text-slate-900">{m.fileErrors}</p>
              <ul className="list-disc pl-5 text-sm text-red-800">
                {result.fileErrors.map((error, i) => (
                  <li key={i}>{m.errorAt(error.line, m.codes[error.code], error.field)}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {result.questions.length ? (
            <ol className="space-y-2" aria-label={m.summary(result.summary.total, result.summary.valid, result.summary.withErrors)}>
              {result.questions.map((question) => (
                <li
                  key={question.line}
                  data-import-line={question.line}
                  className={`rounded-lg border p-3 ${question.errors.length ? 'border-red-300 bg-red-50' : 'border-slate-200'}`}
                >
                  <p className="text-xs text-slate-500">
                    {m.questionLine(question.line)} · {question.type ? t.quiz.questionTypes[question.type] : m.noType} · {m.points(question.points)}
                  </p>
                  <p className="font-medium break-words whitespace-pre-line text-slate-900">{question.prompt}</p>
                  {question.options.length ? (
                    <ul className="mt-1 space-y-0.5 text-sm">
                      {question.options.map((option) => (
                        <li key={option.letter} className={option.isCorrect ? 'font-medium text-emerald-800' : 'text-slate-700'}>
                          {option.isCorrect ? '✓ ' : '• '}
                          {option.letter}. {optionText(question.type, option.text)}
                          {option.isCorrect ? <span className="sr-only"> {m.correctSr}</span> : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {question.errors.length ? (
                    <ul className="mt-1 list-disc pl-5 text-sm text-red-800">
                      {question.errors.map((error, i) => (
                        <li key={i}>{m.errorAt(error.line, m.codes[error.code], error.field)}</li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : null}
          <div className="flex justify-end">
            <Button type="button" disabled={!canApply || applyAction.pending} onClick={() => void apply()}>
              {applyAction.pending ? m.applying : m.apply(result.summary.valid)}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
