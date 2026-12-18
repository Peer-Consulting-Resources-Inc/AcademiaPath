'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocale } from '@/components/i18n/LocaleProvider';
import { useSession } from '@/components/session/SessionProvider';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { InfoPopover } from '@/components/ui/InfoPopover';
import { isApiError } from '@/lib/api/client';
import { api } from '@/lib/api/endpoints';
import type { StudyPackCardState, StudyPackStudentModule } from '@/lib/api/types';
import { StudyFrame, type StudyBase } from './chrome';
import { sourceLabel } from './shared';

type Card = StudyPackStudentModule['module']['flashcards'][number];
type Filter = 'all' | 'due' | 'mistakes';

/**
 * AP-STUDY-03 flashcards: a card flips in 3D (instantly with reduced motion) with a click, Space or Enter; ← and → move
 * between cards. "I knew it" moves the card up a Leitner box (1–5, due again later), "Not yet" sends it back to box 1
 * (due today, counted in My mistakes). Due today and My mistakes come from the server's Leitner state; Shuffle changes
 * the order. Ungraded.
 */
export function FlashcardsView({ courseId, activityId, initialModule }: { courseId: string; activityId: string; initialModule: string | null }) {
  return (
    <StudyFrame courseId={courseId} activityId={activityId} current="flashcards">
      {(base, refresh) => <Deck base={base} courseId={courseId} activityId={activityId} initialModule={initialModule} onReviewed={refresh} />}
    </StudyFrame>
  );
}

function Deck({ base, courseId, activityId, initialModule, onReviewed }: { base: StudyBase; courseId: string; activityId: string; initialModule: string | null; onReviewed: () => Promise<void> }) {
  const { t } = useLocale();
  const f = t.studyPacks.flashcards;
  const { handleUnauthorized, getCsrfToken } = useSession();
  const modules = base.outline.modules;
  const [moduleId, setModuleId] = useState(modules.some((module) => module.id === initialModule) ? initialModule! : (modules[0]?.id ?? ''));
  const [cards, setCards] = useState<Card[] | null>(null);
  const [states, setStates] = useState<Map<string, StudyPackCardState>>(new Map());
  // AP-STUDY-04: cards whose term was answered wrong in a practice test or mock exam (from the server).
  const [practiceMistakes, setPracticeMistakes] = useState<Set<string>>(new Set());
  const [offset, setOffset] = useState(0);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [shuffled, setShuffled] = useState<string[] | null>(null);
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const cardButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!moduleId) return;
    let active = true;
    setCards(null);
    setFailed(false);
    Promise.all([api.getStudyPackModule(courseId, activityId, moduleId), api.listStudyPackCards(courseId, activityId, moduleId)]).then(
      ([detail, list]) => {
        if (!active) return;
        setCards(detail.module.flashcards);
        setStates(new Map(list.items.map((item) => [item.cardId, item])));
        setPracticeMistakes(new Set(list.practiceMistakeCardIds));
        // Due dates follow the server's clock, not the device's.
        setOffset(Date.parse(list.now) - Date.now());
        setIndex(0);
        setFlipped(false);
        setShuffled(null);
      },
      (failure: unknown) => {
        if (isApiError(failure, 401)) handleUnauthorized();
        if (active) setFailed(true);
      },
    );
    const url = new URL(window.location.href);
    url.searchParams.set('module', moduleId);
    window.history.replaceState(window.history.state, '', url);
    return () => {
      active = false;
    };
  }, [courseId, activityId, moduleId, handleUnauthorized]);

  const isDue = useCallback((card: Card) => {
    const state = states.get(card.id);
    // Box 1 is due again at once (its due time is the review's own instant on the server). Counting it by box keeps a card
    // just marked "Not yet" in Due today however the request timings skew the clock offset.
    return !state || state.box === 1 || Date.parse(state.dueAt) <= Date.now() + offset;
  }, [states, offset]);
  const isMistake = useCallback((card: Card) => states.get(card.id)?.lastResult === 'unknown' || practiceMistakes.has(card.id), [states, practiceMistakes]);

  const deck = useMemo(() => {
    if (!cards) return [];
    const ordered = shuffled ? shuffled.map((id) => cards.find((card) => card.id === id)!).filter(Boolean) : cards;
    return ordered.filter((card) => (filter === 'due' ? isDue(card) : filter === 'mistakes' ? isMistake(card) : true));
  }, [cards, shuffled, filter, isDue, isMistake]);
  const counts = { all: cards?.length ?? 0, due: cards?.filter(isDue).length ?? 0, mistakes: cards?.filter(isMistake).length ?? 0 };
  const position = deck.length ? index % deck.length : 0;
  const card = deck[position] ?? null;
  const state = card ? states.get(card.id) : undefined;

  const go = (step: number) => {
    if (!deck.length) return;
    setIndex((position + step + deck.length) % deck.length);
    setFlipped(false);
    setSaveError(false);
  };
  const review = async (known: boolean) => {
    if (!card) return;
    setSaving(true);
    setSaveError(false);
    try {
      const next = await api.reviewStudyPackCard(courseId, activityId, card.id, known, await getCsrfToken());
      setStates((all) => new Map(all).set(card.id, next));
      // Knowing a card takes it out of My mistakes, also when it got there from a practice answer.
      if (known) setPracticeMistakes((all) => new Set([...all].filter((id) => id !== card.id)));
      setFlipped(false);
      // In Due today and My mistakes, a reviewed card may leave the list: the next card takes its place.
      if (filter === 'all' || !known) setIndex(position + 1);
      else setIndex(position);
      void onReviewed();
      cardButton.current?.focus();
    } catch (failure) {
      if (isApiError(failure, 401)) handleUnauthorized();
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };
  // Space flips and ← → move between cards anywhere on the page, except inside form fields and on other buttons.
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.altKey || event.ctrlKey || event.metaKey || target?.closest('input, select, textarea, [role="dialog"]')) return;
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        goRef.current(event.key === 'ArrowRight' ? 1 : -1);
      } else if (event.key === ' ' && !target?.closest('button, a')) {
        event.preventDefault();
        setFlipped((value) => !value);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const shuffle = () => {
    if (shuffled) return setShuffled(null);
    const ids = (cards ?? []).map((entry) => entry.id);
    for (let i = ids.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    }
    setShuffled(ids);
    setIndex(0);
    setFlipped(false);
  };

  return (
    <section aria-labelledby="flashcards-heading" className="mx-auto max-w-[760px] space-y-5" data-testid="flashcards">
      <div className="space-y-2">
        <h1 id="flashcards-heading" className="text-[1.75rem] leading-tight font-bold text-brand-700 sm:text-[2.1rem]">
          {f.heading}
        </h1>
        <p className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          {f.intro}
          <InfoPopover>{f.howItWorks}</InfoPopover>
        </p>
        <p className="text-xs text-slate-500">{t.studyPacks.ungraded}</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm font-medium text-slate-800">
          {t.studyPacks.chooseModule}
          <select
            value={moduleId}
            onChange={(event) => setModuleId(event.target.value)}
            className="mt-1 block w-full max-w-sm rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            {modules.map((module) => (
              <option key={module.id} value={module.id} lang={base.outline.language}>
                {module.title}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div role="group" aria-label={f.filters} className="flex flex-wrap gap-2">
        {(['all', 'due', 'mistakes'] as const).map((value) => (
          <Button
            key={value}
            size="sm"
            variant={filter === value ? 'primary' : 'secondary'}
            aria-pressed={filter === value}
            onClick={() => {
              setFilter(value);
              setIndex(0);
              setFlipped(false);
            }}
          >
            {f[value](counts[value])}
          </Button>
        ))}
        <Button size="sm" variant="ghost" aria-pressed={shuffled !== null} onClick={shuffle} disabled={!cards?.length}>
          {f.shuffle}
        </Button>
      </div>

      {failed ? (
        <Alert tone="error">{t.studyPacks.reader.loadError}</Alert>
      ) : !cards ? (
        <p role="status" className="text-sm text-slate-600">
          {t.studyPacks.reader.loading}
        </p>
      ) : !card ? (
        <p className="rounded-2xl bg-white p-6 text-center text-slate-700 ring-1 ring-slate-200" role="status">
          {filter === 'due' ? f.noneDue : filter === 'mistakes' ? f.noMistakes : f.noCards}
        </p>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-600">
            <span aria-live="polite">{f.cardOf(position + 1, deck.length)}</span>
            <Badge tone={state ? 'brand' : 'neutral'}>{state ? f.box(state.box) : f.newCard}</Badge>
          </div>
          <div style={{ perspective: '1400px' }}>
            <button
              ref={cardButton}
              type="button"
              onClick={() => setFlipped((value) => !value)}
              className="relative block h-72 w-full rounded-3xl text-left"
              data-testid="flashcard"
              data-flipped={flipped ? 'true' : 'false'}
            >
              <span
                className="absolute inset-0 block transition-transform duration-500 ease-out motion-reduce:transition-none"
                style={{ transformStyle: 'preserve-3d', transform: flipped ? 'rotateY(180deg)' : 'none' }}
              >
                <span
                  aria-hidden={flipped}
                  className="absolute inset-0 flex flex-col gap-3 overflow-y-auto rounded-3xl bg-white p-6 shadow-xl ring-1 ring-slate-200"
                  style={{ backfaceVisibility: 'hidden' }}
                >
                  <span className="eyebrow text-slate-500">
                    {f.question} · {t.studyPacks.flashcardKinds[card.kind]}
                  </span>
                  <span lang={base.outline.language} className="text-xl leading-relaxed font-semibold break-words text-slate-900">
                    {card.front}
                  </span>
                  <span className="mt-auto text-xs text-slate-500">{f.showAnswer}</span>
                </span>
                <span
                  aria-hidden={!flipped}
                  className="absolute inset-0 flex flex-col gap-3 overflow-y-auto rounded-3xl bg-brand-700 p-6 text-white shadow-xl"
                  style={{ backfaceVisibility: 'hidden', transform: 'rotateY(180deg)' }}
                >
                  <span className="eyebrow text-brand-100">{f.answer}</span>
                  <span lang={base.outline.language} className="text-xl leading-relaxed font-semibold break-words">
                    {card.back}
                  </span>
                  <span className="mt-auto text-xs text-brand-100">
                    {[card.source ? t.studyPacks.source(sourceLabel(t, card.source.label)) : null, card.edited ? t.studyPacks.edited : null, card.team ? t.studyPacks.team.badge : null].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </span>
            </button>
          </div>
          <p className="text-xs text-slate-500">{f.keys}</p>
          {flipped ? (
            <div className="flex flex-wrap justify-center gap-3">
              <Button onClick={() => void review(true)} disabled={saving}>
                {f.knew}
              </Button>
              <Button variant="secondary" onClick={() => void review(false)} disabled={saving}>
                {f.notYet}
              </Button>
            </div>
          ) : null}
          {saveError ? <Alert tone="error">{f.saveError}</Alert> : null}
          <div className="flex justify-between gap-2">
            <Button variant="ghost" size="sm" onClick={() => go(-1)}>
              ← {f.previous}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => go(1)}>
              {f.next} →
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
