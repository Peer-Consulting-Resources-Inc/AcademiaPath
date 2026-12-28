'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { api } from '@/lib/api/endpoints';

/**
 * AP-REBUILD-01: whether content waits for a second person before students see it, an institution setting. Every staff
 * component that words or offers publishing reads it, so the page keeps one copy, read again when a component appears and
 * the copy is a few seconds old. It only decides what the page offers: the API applies the rule.
 */
const FRESH_MS = 5000;
let required: boolean | null = null;
let loadedAt = 0;
let loading = false;
const listeners = new Set<() => void>();

const store = (value: boolean) => {
  required = value;
  loadedAt = Date.now();
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

function refresh() {
  if (loading || Date.now() - loadedAt < FRESH_MS) return;
  loading = true;
  api
    .contentReview()
    // Without an answer the page offers the default (publish directly); the API refuses what is not allowed.
    .then(({ required: value }) => store(value), () => store(required ?? false))
    .finally(() => {
      loading = false;
    });
}

/** `null` until it is known. `wanted` is false for people the setting does not concern (students): nothing is requested. */
export function useContentReview(wanted = true): boolean | null {
  useEffect(() => {
    if (wanted) refresh();
  }, [wanted]);
  return useSyncExternalStore(
    subscribe,
    () => required,
    () => null,
  );
}

/** After an administrator changed the setting on this page. */
export const contentReviewChanged = store;
