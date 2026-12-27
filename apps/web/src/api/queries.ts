import { QueryCache, QueryClient } from '@tanstack/react-query';

import { readKept, readOwn, writeKept, writeOwn } from '../kept.ts';
import { loadNewVersion } from '../offline/start.tsx';
import { run } from '../run.ts';
import type { Answer, ApiError, ReadRoute } from './call.ts';
import { waitBefore } from './repeat.ts';

type Me = Answer<'GET /v1/me'>;
const ME = 'GET /v1/me';
const SETTINGS = 'GET /v1/settings';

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

/** The memory of one person. Two answers are also kept on the phone, so that the app knows them without a connection. */
export function createQueries(): QueryClient {
  const queries: QueryClient = new QueryClient({
    queryCache: new QueryCache({
      onSuccess(data, { queryKey: [route] }) {
        if (route === ME) writeOwn('me', { ...(data as Me), email: null, phone: null });
        if (route === SETTINGS) writeKept('settings', data);
      },
      onError(error, { queryKey: [route] }) {
        // Not somebody who can do anything here, at least not now.
        const { code } = error as ApiError;
        if (route === ME && code.startsWith('account_')) writeOwn('me', undefined);
        lookAgain(queries, error as ApiError);
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        networkMode: 'always', // in a hall a phone often thinks that it has a connection, or none
        retry: (tries, error) => waitBefore(error as ApiError, tries) !== undefined,
        retryDelay: (tries, error) => waitBefore(error as ApiError, tries) ?? 0,
      },
    },
  });
  const me = readOwn<Me>('me');
  if (me !== undefined) queries.setQueryData([ME, {}], me, { updatedAt: 1 });
  const settings = readKept<Answer<typeof SETTINGS>>('settings');
  if (settings !== undefined) queries.setQueryData([SETTINGS, {}], settings, { updatedAt: 1 });
  return queries;
}
