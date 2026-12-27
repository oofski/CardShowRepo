'use client';
import { useEffect } from 'react';

import type { Answer } from '../../api/call.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { usePhone } from '../../kept.ts';

export type Show = Answer<'GET /v1/shows'>['shows'][number];

export const useShows = () => useAnswer('GET /v1/shows', {});

/**
 * The show where this phone is: the one that somebody has opened while it was on, or the only one that is on. We never
 * ask the phone for its place. `several`: more than one is on, and nobody has said which.
 */
export function useTheShow(): {
  show: Show | undefined;
  on: readonly Show[];
  choose: (showId: string) => void;
} {
  const [chosen, setChosen] = usePhone<string | undefined>('show', undefined);
  const on = useShows().data?.shows.filter(({ isOn }) => isOn) ?? [];
  const show = on.find(({ id }) => id === chosen) ?? (on.length === 1 ? on[0] : undefined);
  return { show, on, choose: setChosen };
}

/** Somebody has opened something at this show, so they are there. `showId` only while it is on. */
export function useAtShow(showId: string | undefined): void {
  const [, setChosen] = usePhone<string | undefined>('show', undefined);
  useEffect(() => {
    if (showId !== undefined) setChosen(showId);
  }, [showId, setChosen]);
}
