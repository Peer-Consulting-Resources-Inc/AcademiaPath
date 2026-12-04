'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { LessonMarkdown } from './LessonMarkdown';
import { applyMarkdown, changedRange, MARKDOWN_ACTIONS, type MarkdownAction } from './markdownEditing';

export type LessonFormat = 'plain' | 'markdown';
type Tab = 'write' | 'preview';

const SHORTCUTS: Partial<Record<string, MarkdownAction>> = { b: 'bold', i: 'italic', k: 'link' };
const KEY_SHORTCUTS: Partial<Record<MarkdownAction, string>> = { bold: 'Control+B Meta+B', italic: 'Control+I Meta+I', link: 'Control+K Meta+K' };
const textareaClasses = 'mt-1 block w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 shadow-sm';

/**
 * Changes the text box to `next` through the browser's own editing command, replacing only the changed range, so the
 * change joins the text box's native undo history (Ctrl/Cmd+Z; Ctrl/Cmd+Shift+Z or Ctrl+Y redo) and fires the usual
 * input event, which updates the form. False when the browser lacks the command or did not produce exactly `next`; the
 * caller then sets the text itself.
 */
function editNatively(element: HTMLTextAreaElement, next: string): boolean {
  const { start, end, text } = changedRange(element.value, next);
  element.focus();
  element.setSelectionRange(start, end);
  try {
    const done = text ? document.execCommand('insertText', false, text) : document.execCommand('delete', false);
    return done && element.value === next;
  } catch {
    return false;
  }
}

/**
 * AP-CONTENT-01 lesson text: the author chooses plain text or formatted text (Markdown). Markdown has Write and Preview
 * tabs (the ARIA tabs pattern) and a toolbar (the ARIA toolbar pattern: one Tab stop, arrow keys between buttons) whose
 * buttons, and Ctrl/Cmd+B, I and K in the text, insert Markdown at the cursor or around the selection. Switching a lesson
 * that has text from plain to Markdown opens the preview, so the author sees how it will look before saving.
 */
export function LessonEditor({
  idPrefix,
  body,
  onBodyChange,
  format,
  onFormatChange,
  error,
  maxLength,
}: {
  idPrefix: string;
  body: string;
  onBodyChange: (body: string) => void;
  format: LessonFormat;
  onFormatChange: (format: LessonFormat) => void;
  error?: string;
  maxLength: number;
}) {
  const { t } = useLocale();
  const f = t.content.form;
  const [tab, setTab] = useState<Tab>('write');
  const [switched, setSwitched] = useState(false);
  const [focusedTool, setFocusedTool] = useState(0);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const pendingSelection = useRef<[number, number] | null>(null);
  const toolButtons = useRef<Array<HTMLButtonElement | null>>([]);
  const tabButtons = useRef<Record<Tab, HTMLButtonElement | null>>({ write: null, preview: null });
  const textId = `${idPrefix}-body`;
  const describedBy = `${idPrefix}-body-hint${error ? ` ${idPrefix}-body-error` : ''}`;

  // Restores the selection after a toolbar change has been rendered.
  useEffect(() => {
    const selection = pendingSelection.current;
    if (!selection || !textarea.current) return;
    pendingSelection.current = null;
    textarea.current.focus();
    textarea.current.setSelectionRange(selection[0], selection[1]);
  }, [body]);

  const apply = (action: MarkdownAction) => {
    const element = textarea.current;
    if (!element) return;
    const edit = applyMarkdown(action, body, element.selectionStart, element.selectionEnd, f.insert);
    if (edit.value.length > maxLength) return;
    // AP-FIX-01: through the native editing command, so Ctrl/Cmd+Z can undo it; its input event updates `body`.
    if (element.value === body && editNatively(element, edit.value)) {
      element.setSelectionRange(edit.selectionStart, edit.selectionEnd);
      return;
    }
    // Fallback (no native command): set the text directly; the selection is restored once it has been rendered.
    pendingSelection.current = [edit.selectionStart, edit.selectionEnd];
    onBodyChange(edit.value);
  };

  const chooseFormat = (next: LessonFormat) => {
    if (next === format) return;
    onFormatChange(next);
    const fromPlain = format === 'plain' && next === 'markdown' && body.trim().length > 0;
    setSwitched(fromPlain);
    setTab(fromPlain ? 'preview' : 'write');
  };

  const onTextKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    const action = SHORTCUTS[event.key.toLowerCase()];
    if (!action) return;
    event.preventDefault();
    apply(action);
  };

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = MARKDOWN_ACTIONS.length - 1;
    const next =
      event.key === 'ArrowRight' ? (focusedTool === last ? 0 : focusedTool + 1)
      : event.key === 'ArrowLeft' ? (focusedTool === 0 ? last : focusedTool - 1)
      : event.key === 'Home' ? 0
      : event.key === 'End' ? last
      : null;
    if (next === null) return;
    event.preventDefault();
    setFocusedTool(next);
    toolButtons.current[next]?.focus();
  };

  const switchTab = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next: Tab = event.key === 'Home' ? 'write' : event.key === 'End' ? 'preview' : tab === 'write' ? 'preview' : 'write';
    setTab(next);
    tabButtons.current[next]?.focus();
  };

  const textArea = (
    <textarea
      ref={textarea}
      id={textId}
      rows={10}
      value={body}
      maxLength={maxLength}
      onChange={(event) => onBodyChange(event.target.value)}
      onKeyDown={format === 'markdown' ? onTextKeyDown : undefined}
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy}
      className={`${textareaClasses} ${error ? 'border-red-500' : 'border-slate-300'} ${format === 'markdown' ? 'font-mono' : ''}`}
    />
  );
  const hint = (
    <p id={`${idPrefix}-body-hint`} className="mt-1 text-xs text-slate-500">
      {format === 'markdown' ? f.markdownHint : f.lessonTextHint}
    </p>
  );
  // Outside the tab panels, so it stays visible on the Preview tab.
  const errorText = error ? (
    <p id={`${idPrefix}-body-error`} className="mt-1 text-sm text-red-700">
      {error}
    </p>
  ) : null;

  return (
    <div className="space-y-3" data-lesson-editor={format}>
      <fieldset>
        <legend className="text-sm font-medium text-slate-800">{f.formatLegend}</legend>
        <div className="mt-1 flex flex-wrap gap-4">
          {(['markdown', 'plain'] as const).map((value) => (
            <label key={value} className="flex items-center gap-2 text-sm text-slate-800">
              <input type="radio" name={`${idPrefix}-format`} value={value} checked={format === value} onChange={() => chooseFormat(value)} />
              {value === 'markdown' ? f.formatMarkdown : f.formatPlain}
            </label>
          ))}
        </div>
      </fieldset>
      {format === 'plain' ? (
        <div>
          <label htmlFor={textId} className="block text-sm font-medium text-slate-800">
            {f.lessonText}
          </label>
          {textArea}
          {hint}
          {errorText}
        </div>
      ) : (
        <div>
          {switched ? (
            <p role="status" className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {f.switchedToMarkdown}
            </p>
          ) : null}
          <div role="tablist" aria-label={f.editorTabs} className="flex gap-1 border-b border-slate-200" onKeyDown={switchTab}>
            {(['write', 'preview'] as const).map((value) => (
              <button
                key={value}
                ref={(element) => {
                  tabButtons.current[value] = element;
                }}
                type="button"
                role="tab"
                id={`${idPrefix}-tab-${value}`}
                aria-selected={tab === value}
                aria-controls={`${idPrefix}-panel-${value}`}
                tabIndex={tab === value ? 0 : -1}
                onClick={() => setTab(value)}
                className={`-mb-px rounded-t-lg border px-3 py-1.5 text-sm font-medium ${tab === value ? 'border-slate-200 border-b-white bg-white text-brand-700' : 'border-transparent text-slate-600 hover:text-slate-900'}`}
              >
                {value === 'write' ? f.write : f.preview}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`${idPrefix}-panel-write`} aria-labelledby={`${idPrefix}-tab-write`} hidden={tab !== 'write'} className="pt-3">
            <div role="toolbar" aria-label={f.toolbar} aria-controls={textId} className="flex flex-wrap gap-1" onKeyDown={moveFocus}>
              {MARKDOWN_ACTIONS.map((action, index) => (
                <button
                  key={action}
                  ref={(element) => {
                    toolButtons.current[index] = element;
                  }}
                  type="button"
                  aria-label={f.tools[action]}
                  aria-keyshortcuts={KEY_SHORTCUTS[action]}
                  title={f.tools[action]}
                  tabIndex={index === focusedTool ? 0 : -1}
                  onFocus={() => setFocusedTool(index)}
                  // Keeps the text selection while clicking; the keyboard path keeps it anyway.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => apply(action)}
                  className={`rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-800 hover:bg-slate-50 ${action === 'bold' ? 'font-bold' : action === 'italic' ? 'italic' : ''}`}
                  data-tool={action}
                >
                  {f.toolLabels[action]}
                </button>
              ))}
            </div>
            <label htmlFor={textId} className="mt-3 block text-sm font-medium text-slate-800">
              {f.lessonText}
            </label>
            {textArea}
            {hint}
          </div>
          <div
            role="tabpanel"
            id={`${idPrefix}-panel-preview`}
            aria-labelledby={`${idPrefix}-tab-preview`}
            hidden={tab !== 'preview'}
            tabIndex={0}
            className="min-h-24 rounded-b-lg border border-t-0 border-slate-200 p-3"
            data-lesson-preview
          >
            {tab === 'preview' ? body.trim() ? <LessonMarkdown body={body} /> : <p className="text-sm text-slate-500">{f.previewEmpty}</p> : null}
          </div>
          {errorText}
        </div>
      )}
    </div>
  );
}
