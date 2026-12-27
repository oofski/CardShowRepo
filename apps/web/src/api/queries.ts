import { QueryCache, QueryClient, type QueryKey } from '@tanstack/react-query';

import { readSettings, writeSettings } from '../kept.ts';
import { loadNewVersion } from '../offline/start.tsx';
import { run } from '../run.ts';
import type { Answer, ApiError, ReadRoute } from './call.ts';
import { waitBefore } from './repeat.ts';

const ME = 'GET /v1/me';
const SETTINGS = 'GET /v1/settings';

/** One person has fewer open offers than that. */
export const OWN_OFFERS = { query: { tab: 'pending', as: 'buyer', limit: 100 } } as const;

/** Nothing else tells somebody about an offer that is over in half an hour. */
export const NEWS_EVERY_MS = 30_000;

/** Nobody asks for the same thing again before that. */
const FRESH_MS = 15_000;

/**
 * What nearly every page shows a bit of, so it would be asked for with each card that somebody opens. When there is news
 * and after an own action it is loaded again at once. Of the shows only a new one comes later.
 */
const KEPT: QueryKey[] = [
  ['GET /v1/follows/ids'],
  ['GET /v1/deals', { query: { tab: 'pending', limit: 1 } }],
  ['GET /v1/deals', OWN_OFFERS],
  ['GET /v1/shows'],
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
    run(() => queries.invalidateQueries({ queryKey: [about] }));
  }
}

/** Asks at once. A request that hangs is given up first, or the library would wait for its end. */
export async function askAgain(queries: QueryClient, queryKey: QueryKey): Promise<void> {
  await queries.cancelQueries({ queryKey, exact: true });
  await queries.refetchQueries({ queryKey, exact: true });
}

/** The memory of one person. The settings are also kept on the phone, so that the app knows them without a connection. */
export function createQueries(): QueryClient {
  const queries: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onSuccess(data, { queryKey: [route] }) {
        if (route === SETTINGS) writeSettings(data);
      },
      onError(error) {
        lookAgain(queries, error as ApiError);
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: FRESH_MS,
        // The same for a no. Otherwise each part that appears on the page would ask once more.
        retryOnMount: ({ state }) => Date.now() - state.errorUpdatedAt > FRESH_MS,
        networkMode: 'always', // in a hall a phone often thinks that it has a connection, or none
        refetchOnReconnect: true, // which 'always' switches off
        // Whoever waits for a page wants to know why. It loads again by itself when they come back to it.
        retry: (tries, error) => (waitBefore(error as ApiError, tries) ?? Infinity) <= 10_000,
        retryDelay: (tries, error) => waitBefore(error as ApiError, tries) ?? 0,
      },
    },
  });
  // Loaded at the start, when the app was away for a while, and after payments_off.
  queries.setQueryDefaults([SETTINGS], { staleTime: 10 * 60_000 });
  for (const queryKey of KEPT) queries.setQueryDefaults(queryKey, { staleTime: 5 * 60_000 });
  // The bell asks by itself that often, so no page has to.
  queries.setQueryDefaults(['GET /v1/notifications/count'], { staleTime: NEWS_EVERY_MS });
  const settings = readSettings<Answer<typeof SETTINGS>>();
  if (settings !== undefined) queries.setQueryData([SETTINGS, {}], settings, { updatedAt: 1 });
  return queries;
}
