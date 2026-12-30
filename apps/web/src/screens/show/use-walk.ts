'use client';
import { useEffect, useRef } from 'react';

import { OWN_OFFERS } from '../../api/queries.ts';
import type { Offer, Show } from '../../api/schema.ts';
import { type Asked, useAnswer } from '../../api/use-answer.ts';
import { useWho } from '../../person.tsx';
import { useWatched, WATCH_MS } from '../deals/watched.ts';
import { isRunning } from '../home/waits.ts';
import { useMarks } from './marks.ts';
import { type Booth, listStops, type Mark, type Marks, runsAt, type Stop } from './walk.ts';

/** For how long the page can show what it knows from before. */
const GOOD_FOR_MS = 15_000;
const NO_BOOTHS: readonly Booth[] = [];
/** Nobody walks through a show that has not begun. */
const NOTHING_SEEN: Marks = {};

export interface Walk {
  /** Undefined for a stranger, and until both answers are there: a list with an old price would send somebody the wrong way. */
  stops: { open: Stop[]; done: Stop[] } | undefined;
  isLoading: boolean;
  /** All offers and holds of this person, as they are by now. */
  offers: readonly Offer[];
  asked: readonly Asked<unknown>[];
  setMark: (stop: Stop, is: Mark['is'] | undefined) => void;
  /** Something has ended. */
  reload: () => void;
}

/** What this person looks for at a show, booth by booth. It looks every ten seconds while something runs at a booth. */
export function useWalk(show: Show, booths: readonly Booth[] | undefined, now: number): Walk {
  const isIn = useWho().state === 'account' && !show.isOver && !show.isCancelled;
  const waiting = useWatched(
    'GET /v1/me/waiting',
    isIn ? {} : 'skip',
    (known) => (show.isOn && isRunning(known) ? WATCH_MS : undefined),
    GOOD_FOR_MS,
  );
  const mine = useAnswer(
    'GET /v1/shows/{showId}/mine',
    isIn ? { path: { showId: show.id } } : 'skip',
    { goodFor: GOOD_FOR_MS },
  );
  // Of their own offers that one has only the first few.
  const { offers: yours = [], theirs } = waiting.data ?? {};
  const hasMore = (theirs?.count ?? 0) > (theirs?.offers.length ?? 0);
  const all = useAnswer('GET /v1/deals', hasMore ? OWN_OFFERS : 'skip');
  const offers = [...(all.data?.deals ?? []), ...(theirs?.offers ?? []), ...yours];
  const { marks, setMark } = useMarks(show.id);

  // Another offer or hold: the seller has answered, or a time is over. Then other cards are free, too.
  const running = offers.map(({ id, status }) => `${id} ${status}`).join();
  const before = useRef<string>(undefined);
  const { reload } = mine;
  useEffect(() => {
    if (waiting.data === undefined) return;
    if (before.current !== undefined && before.current !== running) reload();
    before.current = running;
  }, [running, waiting.data, reload]);

  const isSettled = waiting.data !== undefined || waiting.error !== null;
  const stops =
    isIn && mine.data && isSettled
      ? listStops({
          showId: show.id,
          list: mine.data,
          offers,
          booths: booths ?? NO_BOOTHS,
          marks: show.isOn ? marks : NOTHING_SEEN,
          now,
        })
      : undefined;
  return {
    stops,
    isLoading: isIn && stops === undefined && mine.error === null,
    offers: yours,
    asked: [waiting, mine],
    setMark: (stop, is) => setMark(stop.id, is && { is, runs: runsAt(stop) }),
    reload: () => {
      waiting.reload();
      mine.reload();
    },
  };
}
