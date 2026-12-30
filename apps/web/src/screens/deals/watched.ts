import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { type Answer, ApiError, type Input, type ReadRoute } from '../../api/call.ts';
import { callFor } from '../../api/needs.ts';
import { loadChanged } from '../../api/queries.ts';
import { type Asked, useAnswer } from '../../api/use-answer.ts';
import { useNewsCount } from '../../parts/Frame.tsx';
import { run } from '../../run.ts';
import { useServices } from '../../services.tsx';
import { LOOK_MS } from '../../within.ts';

/** What the other side has done shows within this time. */
export const WATCH_MS = 10_000;

/** The same as useAnswer(), with its `goodFor`, and again and again for as long as something can still happen. */
export function useWatched<R extends ReadRoute>(
  route: R,
  input: Input<R> | 'skip',
  every: (known: Answer<R>) => number | undefined,
  goodFor?: number,
): Asked<Answer<R>> {
  const known = useQueryClient().getQueryData<Answer<R>>([route, input]);
  return useAnswer(route, input, {
    every: known === undefined ? WATCH_MS : every(known),
    ...(goodFor !== undefined && { goodFor }),
  });
}

/** Asks once more after a tap, for what has to be known before something goes out. After that time it is no connection. */
export function useLook() {
  const { call } = useServices();
  const queries = useQueryClient();
  return <R extends ReadRoute>(route: R, input: Input<R>): Promise<Answer<R>> => {
    const tooLong = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new ApiError(route, 0)), LOOK_MS);
    });
    const answer = queries.fetchQuery<Answer<R>>({
      queryKey: [route, input],
      queryFn: () => callFor(call, route, input),
      staleTime: 0,
    });
    return Promise.race([answer, tooLong]);
  };
}

/** News about what is on the page is read. It asks nothing as long as there is no news. */
export function useSeen(about: string | undefined): void {
  const { call } = useServices();
  const queries = useQueryClient();
  const unread = useNewsCount()?.unread ?? 0;
  /** What was left after the last time is about something else. */
  const last = useRef({ about: '', left: 0 });
  useEffect(() => {
    if (about === undefined) return; // it is not loaded yet
    const isNew = unread > (last.current.about === about ? last.current.left : 0);
    last.current = { about, left: unread };
    if (!isNew) return;
    run(async () => {
      // Whoever looks at the page does not have to know that this did not work.
      const isDone = await call('POST /v1/notifications/read', { body: { about } }).then(
        () => true,
        () => false,
      );
      if (isDone) await loadChanged(queries, ['GET /v1/notifications/count']);
    });
  }, [unread, about, call, queries]);
}
