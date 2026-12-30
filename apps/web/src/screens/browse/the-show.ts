'use client';
import { useEffect } from 'react';

import type { Answer } from '../../api/call.ts';
import { type AskedList, useList } from '../../api/use-answer.ts';
import { usePhone } from '../../kept.ts';

export type Show = Answer<'GET /v1/shows'>['shows'][number];

/**
 * All that are not over, the next one first, and page by page: put a <More> where they end. Those that are on come first,
 * so they are always there.
 */
export function useShows(isAsked = true): {
  list: AskedList<Answer<'GET /v1/shows'>>;
  shows: readonly Show[];
} {
  const list = useList('GET /v1/shows', isAsked ? {} : 'skip');
  return { list, shows: list.data?.flatMap(({ shows }) => shows) ?? [] };
}

/** The show that somebody has opened last while it was on, and the way to choose another one. It can be over by now. */
export const useChosenShow = () => usePhone<string | undefined>('show', undefined);

/**
 * The show where this phone is: the one that somebody has opened while it was on, or the only one that is on. We never
 * ask the phone for its place. `on`: all of them, for the question which one it is.
 */
export function useTheShow(): {
  show: Show | undefined;
  on: readonly Show[];
  choose: (showId: string) => void;
} {
  const [chosen, setChosen] = useChosenShow();
  const on = useShows().shows.filter(({ isOn }) => isOn);
  const show = on.find(({ id }) => id === chosen) ?? (on.length === 1 ? on[0] : undefined);
  return { show, on, choose: setChosen };
}

/** Somebody has opened something at this show, so they are there. `showId` only while it is on. */
export function useAtShow(showId: string | undefined): void {
  const [, setChosen] = useChosenShow();
  useEffect(() => {
    if (showId !== undefined) setChosen(showId);
  }, [showId, setChosen]);
}
