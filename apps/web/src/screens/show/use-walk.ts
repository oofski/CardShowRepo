'use client';
import { useEffect, useRef, useState } from 'react';

import { OWN_OFFERS } from '../../api/queries.ts';
import type { Offer, Show } from '../../api/schema.ts';
import { type Asked, useAnswer } from '../../api/use-answer.ts';
import { usePayments, useWho } from '../../person.tsx';
import { useWatched, WATCH_MS } from '../deals/watched.ts';
import { showNow } from '../home/show-now.ts';
import { isRunning } from '../home/waits.ts';
import { useMarks } from './marks.ts';
import { type Booth, listStops, type Mark, type Marks, runsAt, type Stop } from './walk.ts';

/** For how long the page can show what it knows from before. */
const GOOD_FOR_MS = 15_000;
/** Somebody else buys a card of the list, or it costs something else: there is no news about that. So while it is open it looks. */
const LIST_MS = 60_000;
const NO_BOOTHS: readonly Booth[] = [];
/** Nobody walks through a show that has not begun. */
const NOTHING_SEEN: Marks = {};

export interface Walk {
  /** Undefined for a stranger, and until both answers are there: a list with an old price would send somebody the wrong way. */
  stops: { open: Stop[]; done: Stop[] } | undefined;
  isLoading: boolean;
  /** The list is there, and their offers are not: a price can be another one for them. */
  isPartial: boolean;
  /** All offers and holds of this person, as they are by now. */
  offers: readonly Offer[];
  asked: readonly Asked<unknown>[];
  /** `cardId`: the one that they have got. */
  setMark: (stop: Stop, is: Mark['is'] | undefined, cardId?: string) => void;
  /** Something has ended. */
  reload: () => void;
}

/** What this person looks for at a show, booth by booth. It looks every ten seconds while something runs at a booth. */
export function useWalk(show: Show, booths: readonly Booth[] | undefined, now: number): Walk {
  const isIn = useWho().state === 'account' && !show.isOver && !show.isCancelled;
  const payments = usePayments();
  const waiting = useWatched(
    'GET /v1/me/waiting',
    isIn ? {} : 'skip',
    (known) => (show.isOn && isRunning(known) ? WATCH_MS : undefined),
    GOOD_FOR_MS,
  );
  const mine = useAnswer(
    'GET /v1/shows/{showId}/mine',
    isIn ? { path: { showId: show.id } } : 'skip',
    { goodFor: GOOD_FOR_MS, every: showNow(show, now).isOpen ? LIST_MS : undefined },
  );
  // Of their own offers that one has only the first few.
  const { offers: yours = [], theirs } = waiting.data ?? {};
  const hasMore = (theirs?.count ?? 0) > (theirs?.offers.length ?? 0);
  const all = useAnswer('GET /v1/deals', hasMore ? OWN_OFFERS : 'skip');
  const offers = [...(all.data?.deals ?? []), ...(theirs?.offers ?? []), ...yours];
  // What waits is asked for more often. A hold that is not in it any more is over, also while the list still has it.
  const isNewer = waiting.data !== undefined && waiting.loadedAt >= mine.loadedAt;
  const holds = isNewer ? [] : (mine.data?.holds ?? []);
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

  // Once it has failed the list is there without it, also while it is asked again.
  const [isTold, setTold] = useState(false);
  if (!isTold && (waiting.data !== undefined || waiting.error !== null)) setTold(true);
  const stops =
    isIn && mine.data && isTold
      ? listStops({
          showId: show.id,
          list: { cards: mine.data.cards, holds },
          offers,
          booths: booths ?? NO_BOOTHS,
          marks: show.isOn ? marks : NOTHING_SEEN,
          payments,
          now,
        })
      : undefined;
  return {
    stops,
    isLoading: isIn && stops === undefined && mine.error === null,
    isPartial: stops !== undefined && waiting.data === undefined,
    offers: [...holds, ...yours],
    asked: [waiting, mine],
    setMark: (stop, is, card) => setMark(stop.id, is && { is, runs: runsAt(stop), card }),
    reload: () => {
      waiting.reload();
      mine.reload();
    },
  };
}
