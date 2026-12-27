import {
  type Query,
  useInfiniteQuery,
  type UseInfiniteQueryResult,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

import { cameBack } from '../router.tsx';
import { run } from '../run.ts';
import { useServices } from '../services.tsx';
import type { Answer, ApiError, Input, ReadRoute } from './call.ts';
import { callFor } from './needs.ts';
import { askAgain } from './queries.ts';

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
  /** A request is on its way. */
  isLoading: boolean;
  /** Asks at once, also while another request hangs. */
  reload: () => void;
}

interface Found {
  error: ApiError | null;
  failureReason: ApiError | null;
  dataUpdatedAt: number;
  isFetching: boolean;
}

function useAsked<T>(route: ReadRoute, input: unknown, data: T | undefined, found: Found) {
  const queries = useQueryClient();
  // With something on the page a problem shows before the last try, which can take a while.
  const error = found.error ?? (data === undefined ? null : found.failureReason);
  const asked: Asked<T> = {
    route,
    data,
    error,
    isOld: data !== undefined && error !== null,
    loadedAt: found.dataUpdatedAt,
    isLoading: found.isFetching,
    reload: () => run(() => askAgain(queries, [route, input])),
  };
  return asked;
}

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
  return useAsked(route, input, result.data, result);
}

/** The routes that answer page by page. */
export type ListRoute = {
  [R in ReadRoute]: Answer<R> extends { next: string | null } ? R : never;
}[ReadRoute];

export interface AskedList<T> extends Asked<T[]> {
  hasMore: boolean;
  isLoadingMore: boolean;
  /** The next page did not come. */
  isMoreMissing: boolean;
  /** The next page. <More> calls it before somebody comes to the end. */
  loadMore: () => void;
}

/** As long as the library remembers a list that is not on the page. */
const LONG_AWAY_MS = 5 * 60_000;

/**
 * The same for a long list. Going back shows it as it was, without a request, unless something about it has changed.
 * After 5 minutes it starts from the top. One that is on the page then loads again when somebody comes back to the app.
 */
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
    // Each of them loads all pages again, so only when that is needed.
    refetchOnMount: ({ state }) => !cameBack() || state.isInvalidated,
    refetchOnReconnect: ({ state }) => state.error !== null,
    refetchOnWindowFocus: ({ state }) => Date.now() - state.dataUpdatedAt > LONG_AWAY_MS,
  });
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = result;
  const isAboutMore = isFetchingNextPage || isFetchNextPageError;
  const none = { error: null, failureReason: null };
  const { error, failureReason, dataUpdatedAt, isFetching } = result;
  const found = { error, failureReason, dataUpdatedAt, isFetching, ...(isAboutMore && none) };
  return {
    ...useAsked(route, input, result.data?.pages, found),
    hasMore: hasNextPage,
    isLoadingMore: isFetchingNextPage,
    isMoreMissing: isFetchNextPageError,
    loadMore: () => {
      if (hasNextPage && !isFetchingNextPage) run(fetchNextPage);
    },
  };
}
