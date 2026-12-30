import {
  type QueryClient,
  type QueryKey,
  type QueryState,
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
import { askAgain, failuresOf, mayRetry } from './queries.ts';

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

/** Nobody waits longer than that for a page that looks again by itself, unless the API wants it. */
const LONGEST_MS = 5 * 60_000;

interface Looked {
  state: QueryState<unknown, ApiError>;
}
/**
 * Milliseconds until a page looks again by itself. While the API is away each pause is half as long again as the one
 * before. Only failures count and no time: after an hour in a pocket the first one says nothing about that hour. And not
 * all phones of a hall ask in the same second. It must not change while the page is drawn again, or the time starts anew.
 */
export function pauseOf(every: number, query: Looked): number {
  const { error, dataUpdatedAt, errorUpdatedAt } = query.state;
  const share = ((dataUpdatedAt + errorUpdatedAt) % 1_000) / 1_000;
  if (error === null) return every + (2 * share - 1) * Math.min(5_000, every / 2);
  const longer = every * 1.5 ** Math.max(failuresOf(query) - 1, 0);
  const wait = Math.max(Math.min(longer, LONGEST_MS), error.waitMs ?? 0);
  return wait * (1 + share / 4);
}

/** For what looks again by itself, and only while the page is visible. */
export function watching(every: number | undefined, queries: QueryClient, queryKey: QueryKey) {
  if (every === undefined) return {};
  return {
    refetchInterval: (query: Looked) => pauseOf(every, query),
    retry: (tries: number, error: ApiError) => {
      // With something on the page it looks again soon anyway. What got lost on the way is worth another try before that.
      // So is "come back in 2 seconds", once: the API says it when it has much to do, and also as long as it is away.
      const last = queries.getQueryState(queryKey)?.status;
      const isNew = last === 'pending' || (last === 'success' && tries === 0);
      return (isNew || error.status === 0) && mayRetry(tries, error);
    },
  };
}

/**
 * Asks the API, and again when the page was away for a while or something about it has changed. 'skip' asks nothing.
 * `every`: milliseconds between two looks. `goesOn`: the request goes on when the part that has asked is gone, for what the
 * next page needs too. Otherwise the library ends it, and the next one asks once more. `goodFor`: how old an answer may be
 * when the part appears, for what is good for longer than others, or for less than on other pages.
 */
export function useAnswer<R extends ReadRoute>(
  route: R,
  input: Input<R> | 'skip',
  {
    every,
    goesOn,
    goodFor,
  }: { every?: number | undefined; goesOn?: boolean; goodFor?: number } = {},
): Asked<Answer<R>> {
  const { call } = useServices();
  const queries = useQueryClient();
  const queryKey = [route, input];
  const result = useQuery<Answer<R>, ApiError>({
    queryKey,
    enabled: input !== 'skip',
    queryFn: (asked) =>
      // Whoever reads `signal` tells the library that it can end the request.
      callFor(call, route, input as Input<R>, { signal: goesOn ? undefined : asked.signal }), // enabled says so
    ...(goodFor !== undefined && { staleTime: goodFor, refetchOnMount: true }),
    ...watching(every, queries, queryKey),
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
 * `isFresh`: for one page that has all of it, and whose numbers stand beside an answer. It is loaded again as often as that.
 */
export function useList<R extends ListRoute>(
  route: R,
  input: Input<R> | 'skip',
  { every, isFresh = false }: { every?: number | undefined; isFresh?: boolean } = {},
): AskedList<Answer<R>> {
  const { call } = useServices();
  const queries = useQueryClient();
  const queryKey = [route, input];
  const result: UseInfiniteQueryResult<{ pages: Answer<R>[] }, ApiError> = useInfiniteQuery({
    queryKey,
    enabled: input !== 'skip',
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => {
      const place = route.startsWith('GET ') ? 'query' : 'body';
      const parts = input as Record<string, object | undefined>; // enabled says so
      const next = { ...parts, [place]: { ...parts[place], after: pageParam } } as Input<R>;
      return callFor(call, route, next, { signal });
    },
    getNextPageParam: (last) => (last as { next: string | null }).next ?? undefined, // see ListRoute
    // Each of them loads all pages again, so only when that is needed. queries.ts has a rule of its own for the shows.
    refetchOnMount:
      isFresh ||
      (queries.getQueryDefaults(queryKey).refetchOnMount ??
        (({ state }) => !cameBack() || state.isInvalidated)),
    refetchOnReconnect: ({ state }) => isFresh || state.error !== null,
    refetchOnWindowFocus: ({ state }) =>
      isFresh || Math.abs(Date.now() - state.dataUpdatedAt) > LONG_AWAY_MS,
    ...watching(every, queries, queryKey),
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
