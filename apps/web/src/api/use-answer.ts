import {
  type Query,
  useInfiniteQuery,
  type UseInfiniteQueryResult,
  useQuery,
  type UseQueryResult,
} from '@tanstack/react-query';

import { cameBack } from '../router.tsx';
import { run } from '../run.ts';
import { useServices } from '../services.tsx';
import type { Answer, ApiError, Input, ReadRoute } from './call.ts';
import { callFor } from './needs.ts';

/** What a screen knows about something that it has asked for. <Loaded> and <Refused> show each of these states. */
export interface Asked<T> {
  route: ReadRoute;
  /** The last answer, also while a new one is on its way. */
  data: T | undefined;
  /** Why the last try did not work. */
  error: ApiError | null;
  /** The last try did not work, and `data` is from before it. Say from when. */
  isOld: boolean;
  /** Milliseconds since 1970, by the clock of this phone. 0 = never. */
  loadedAt: number;
  reload: () => void;
}

const asked = <T>(
  route: ReadRoute,
  { data, error, failureReason, dataUpdatedAt, refetch }: UseQueryResult<T, ApiError>,
): Asked<T> => ({
  route,
  data,
  error,
  // Known before the last try, which can take a while.
  isOld: data !== undefined && (error ?? failureReason) !== null,
  loadedAt: dataUpdatedAt,
  reload: () => run(refetch),
});

/** Not all phones of a hall in the same second. It must not change while the page is drawn again, or the time starts anew. */
const spread = (every: number, { state }: Query<never, ApiError, never>): number => {
  const share = ((state.dataUpdatedAt + state.errorUpdatedAt) % 1_000) / 500 - 1;
  return every + share * Math.min(5_000, every / 2);
};

/**
 * Asks the API, and again when the page was away for a while or something about it has changed. 'skip' asks nothing.
 * `every`: milliseconds between two looks, only while the page is visible.
 */
export function useAnswer<R extends ReadRoute>(
  route: R,
  input: Input<R> | 'skip',
  { every }: { every?: number | undefined } = {},
): Asked<Answer<R>> {
  const { call } = useServices();
  const result = useQuery<Answer<R>, ApiError>({
    queryKey: [route, input],
    enabled: input !== 'skip',
    queryFn: ({ signal }) => callFor(call, route, input as Input<R>, { signal }), // enabled says so
    refetchInterval: every !== undefined && ((query) => spread(every, query as never)),
  });
  return asked(route, result);
}

/** The routes that answer page by page. */
export type ListRoute = {
  [R in ReadRoute]: Answer<R> extends { next: string | null } ? R : never;
}[ReadRoute];

export interface AskedList<T> extends Asked<T[]> {
  hasMore: boolean;
  isLoadingMore: boolean;
  /** The next page. <More> calls it before somebody comes to the end. */
  loadMore: () => void;
}

/** The same for a long list. Going back shows it as it was, without a request. After 5 minutes it starts from the top. */
export function useList<R extends ListRoute>(
  route: R,
  input: Input<R> | 'skip',
): AskedList<Answer<R>> {
  const { call } = useServices();
  const result: UseInfiniteQueryResult<{ pages: Answer<R>[] }, ApiError> = useInfiniteQuery({
    queryKey: [route, input],
    enabled: input !== 'skip',
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => {
      const { query, ...rest } = input as { query?: object }; // enabled says so
      const next = { ...rest, query: { ...query, after: pageParam } } as Input<R>;
      return callFor(call, route, next, { signal });
    },
    getNextPageParam: (last) => (last as { next: string | null }).next ?? undefined, // see ListRoute
    refetchOnMount: () => !cameBack(),
    // Each would load all pages again.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const { data, error, hasNextPage, isFetchingNextPage, fetchNextPage } = result;
  return {
    route,
    data: data?.pages,
    error,
    isOld: data !== undefined && error !== null,
    loadedAt: result.dataUpdatedAt,
    reload: () => run(result.refetch),
    hasMore: hasNextPage,
    isLoadingMore: isFetchingNextPage,
    loadMore: () => {
      if (hasNextPage && !isFetchingNextPage) run(fetchNextPage);
    },
  };
}
