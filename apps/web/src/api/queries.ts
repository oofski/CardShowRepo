import { type Query, QueryCache, QueryClient, type QueryKey } from '@tanstack/react-query';

import { readSettings, writeSettings } from '../kept.ts';
import { loadNewVersion } from '../offline/start.tsx';
import { run } from '../run.ts';
import type { Answer, ApiError, ReadRoute } from './call.ts';
import { waitBefore } from './repeat.ts';

const ME = 'GET /v1/me';
const SETTINGS = 'GET /v1/settings';

/** One person has fewer open offers than that. */
export const OWN_OFFERS = { query: { tab: 'pending', as: 'buyer', limit: 100 } } as const;

/** Nobody asks for the same thing again before that. */
const FRESH_MS = 15_000;

/**
 * What nearly every page shows a bit of. A new page does not ask for it again, or each card that somebody opens would cost
 * five requests. The bell asks by itself, and all of it is loaded again when there is news, after an own action and when
 * somebody comes back to the app.
 */
const KEPT: QueryKey[] = [
  ['GET /v1/notifications/count'],
  ['GET /v1/follows/ids'],
  ['GET /v1/deals', { query: { tab: 'pending', limit: 1 } }],
  ['GET /v1/deals', OWN_OFFERS],
  ['GET /v1/shows'],
];
const KEPT_MS = 5 * 60_000;

/** After these refusals the app knows something wrong about the person or about payments. */
const OUT_OF_DATE: Record<string, ReadRoute> = {
  forbidden: ME,
  account_required: ME,
  account_suspended: ME,
  payments_off: SETTINGS,
};

export function lookAgain(queries: QueryClient, { route, code }: ApiError): void {
  if (code === 'update_required') run(loadNewVersion);
  const about = OUT_OF_DATE[code];
  if (about !== undefined && about !== route) {
    run(() => loadChanged(queries, [about]));
  }
}

/**
 * After a change: what a page shows of these is loaded again, and the rest when a page needs it. What is on its way was
 * asked for before the change. The library would wait for it when it is the first answer, and the page would then show how
 * it was before.
 */
export async function loadChanged(
  queries: QueryClient,
  routes: readonly ReadRoute[],
): Promise<void> {
  const predicate = ({ queryKey: [route] }: Query) => routes.some((one) => one === route);
  await queries.cancelQueries({ predicate });
  await queries.invalidateQueries({ predicate });
}

/** Asks at once. A request that hangs is given up first, or the library would wait for its end. */
export async function askAgain(queries: QueryClient, queryKey: QueryKey): Promise<void> {
  await queries.cancelQueries({ queryKey, exact: true });
  await queries.refetchQueries({ queryKey, exact: true });
}

/** Whoever waits for a page wants to know why. It loads again by itself when they come back to it. */
export const mayRetry = (tries: number, error: ApiError): boolean =>
  (waitBefore(error, tries) ?? Infinity) <= 10_000;

/** How often something had failed when its last answer came. The library only counts all failures. */
const failedBefore = new WeakMap<object, number>();
/** How often in a row it has failed by now. */
export const failuresOf = (query: { state: { errorUpdateCount: number } }): number =>
  query.state.errorUpdateCount - (failedBefore.get(query) ?? 0);

/** The memory of one person. The settings are also kept on the phone, so that the app knows them without a connection. */
export function createQueries(): QueryClient {
  const queries: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onSuccess(data, query) {
        failedBefore.set(query, query.state.errorUpdateCount);
        if (query.queryKey[0] === SETTINGS) writeSettings(data);
      },
      onError(error) {
        lookAgain(queries, error as ApiError);
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: FRESH_MS,
        // The same for a no. Otherwise each part that appears on the page would ask once more.
        retryOnMount: ({ state }) => Math.abs(Date.now() - state.errorUpdatedAt) > FRESH_MS,
        networkMode: 'always', // in a hall a phone often thinks that it has a connection, or none
        refetchOnReconnect: true, // which 'always' switches off
        retry: (tries, error) => mayRetry(tries, error as ApiError),
        // All phones behind one address are told the same time, and must not come back in the same second.
        retryDelay: (tries, error) =>
          (waitBefore(error as ApiError, tries) ?? 0) * (1 + Math.random() / 4),
      },
    },
  });
  // Loaded at the start, when the app was away for a while, and after payments_off.
  queries.setQueryDefaults([SETTINGS], { staleTime: 10 * 60_000 });
  for (const queryKey of KEPT) {
    queries.setQueryDefaults(queryKey, {
      refetchOnMount: ({ state }) =>
        state.isInvalidated || Math.abs(Date.now() - state.dataUpdatedAt) > KEPT_MS,
    });
  }
  const settings = readSettings<Answer<typeof SETTINGS>>();
  if (settings !== undefined) queries.setQueryData([SETTINGS, {}], settings, { updatedAt: 1 });
  return queries;
}
