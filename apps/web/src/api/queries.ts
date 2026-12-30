import {
  onlineManager,
  type Query,
  QueryCache,
  QueryClient,
  type QueryKey,
} from '@tanstack/react-query';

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
  ['GET /v1/me/waiting'],
  ['GET /v1/cards/wanted'],
  ['GET /v1/deals', { query: { tab: 'pending', limit: 1 } }],
  ['GET /v1/deals', OWN_OFFERS],
  ['GET /v1/shows'],
  ['GET /v1/cards/wanted'], // counted once an hour
];
const KEPT_MS = 5 * 60_000;

/** What waits for somebody, and their list for a show, are made of what others say. So they are out of date with each of them. */
const MADE_OF: readonly [ReadRoute, readonly ReadRoute[]][] = [
  ['GET /v1/me/waiting', ['GET /v1/deals', 'GET /v1/sales', 'GET /v1/threads']],
  ['GET /v1/shows/{showId}/mine', ['GET /v1/deals', 'GET /v1/follows', 'GET /v1/wants']],
];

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
  const made = MADE_OF.filter(([, of]) => routes.some((one) => of.includes(one)));
  const all = [...routes, ...made.map(([route]) => route)];
  const predicate = ({ queryKey: [route] }: Query) => all.some((one) => one === route);
  await queries.cancelQueries({ predicate });
  await queries.invalidateQueries({ predicate });
}

/** For somebody who has tapped. Asks at once: a request that hangs is given up, or the library would wait for its end. */
export async function askAgain(queries: QueryClient, queryKey: QueryKey): Promise<void> {
  const query = queries.getQueryCache().find({ queryKey, exact: true });
  if (query) beginAnew(query); // or each tap would make the page wait longer
  await queries.cancelQueries({ queryKey, exact: true });
  await queries.refetchQueries({ queryKey, exact: true });
}

/** Whoever waits for a page wants to know why. It loads again by itself when they come back to it. */
export const mayRetry = (tries: number, error: ApiError): boolean =>
  (waitBefore(error, tries) ?? Infinity) <= 10_000;

interface Failing {
  state: { errorUpdateCount: number; errorUpdatedAt: number };
}
/** How often something had failed before those that count now. The library only counts all failures. */
const failedBefore = new WeakMap<Failing, number>();
/** `failures`: so many of them still count. */
const beginAnew = (query: Failing, failures = 0) =>
  failedBefore.set(query, query.state.errorUpdateCount - failures);
/** When it had failed for the last time. onError() writes it, and the library asks for the next pause before that. */
const failedAt = new WeakMap<Failing, number>();
/** Longer than a page waits by itself. So the phone was in a pocket, and what was before that says nothing any more. */
const POCKET_MS = 10 * 60_000;
const isAfterPocket = (query: Failing): boolean =>
  query.state.errorUpdatedAt - (failedAt.get(query) ?? Infinity) > POCKET_MS;
/** How often in a row it has failed by now. */
export const failuresOf = (query: Failing): number =>
  isAfterPocket(query) ? 1 : query.state.errorUpdateCount - (failedBefore.get(query) ?? 0);

/** The memory of one person. The settings are also kept on the phone, so that the app knows them without a connection. */
export function createQueries(): QueryClient {
  // The library takes it for granted that there is one, and would not notice the first that comes after a start without.
  if (globalThis.navigator?.onLine === false) onlineManager.setOnline(false);
  const queries: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onSuccess(data, query) {
        beginAnew(query);
        if (query.queryKey[0] === SETTINGS) writeSettings(data);
      },
      onError(error, query) {
        if (isAfterPocket(query)) beginAnew(query, 1);
        failedAt.set(query, query.state.errorUpdatedAt);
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
