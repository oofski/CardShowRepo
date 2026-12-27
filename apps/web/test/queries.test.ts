import { setImmediate } from 'node:timers/promises';

import { QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, test, vi } from 'vitest';

import { ApiError, type Call, type Route } from '../src/api/call.ts';
import { createQueries, loadChanged, lookAgain } from '../src/api/queries.ts';
import { API_VERSION } from '../src/api/schema.ts';
import { createAuth } from '../src/auth/session.ts';
import { loadNewVersion } from '../src/offline/start.tsx';
import { usePayments } from '../src/person.tsx';
import { type Services, ServicesContext } from '../src/services.tsx';
import { pretendBrowser } from './browser.ts';

vi.mock(import('../src/offline/start.tsx'));

beforeEach(() => {
  vi.mocked(loadNewVersion).mockReset().mockResolvedValue(true);
  return () => {
    vi.unstubAllGlobals();
  };
});

const refuse = (code: string, route: Route = 'POST /v1/items/{itemId}/offers', waitMs?: number) =>
  new ApiError(route, code === 'too_many_requests' ? 429 : 403, { code }, waitMs);

test.each([
  ['payments_off', 'GET /v1/settings'],
  ['account_suspended', 'GET /v1/me'],
  ['account_required', 'GET /v1/me'],
  ['forbidden', 'GET /v1/me'],
  ['on_hold', undefined],
])('after %s the app loads what it knows wrong: %s', async (code, route) => {
  pretendBrowser();
  const queries = createQueries();
  const known = ['GET /v1/settings', 'GET /v1/me', 'GET /v1/deals'];
  for (const one of known) queries.setQueryData([one, {}], 'known');
  const wrong = () => known.filter((one) => queries.getQueryState([one, {}])?.isInvalidated);
  // Its own refusal is no reason to ask the same again, or it never ends.
  if (route !== undefined) lookAgain(queries, refuse(code, route as Route));
  await setImmediate();
  expect(wrong()).toEqual([]);
  lookAgain(queries, refuse(code));
  await setImmediate();
  expect(wrong()).toEqual(route === undefined ? [] : [route]);
});

test('what loads for the first time while something changes shows how it is after the change', async () => {
  pretendBrowser();
  const queries = createQueries();
  const answers = [Promise.withResolvers<string>(), Promise.withResolvers<string>()];
  let asked = 0;
  const page = new QueryObserver(queries, {
    queryKey: ['GET /v1/deals', {}],
    queryFn: () => answers[asked++]?.promise ?? 'asked too often',
  });
  const leave = page.subscribe(() => {});
  const isLoaded = loadChanged(queries, ['GET /v1/deals']);
  answers[0]?.resolve('before');
  answers[1]?.resolve('after');
  await isLoaded;
  expect(page.getCurrentResult().data).toBe('after');
  expect(asked).toBe(2);
  leave();
});

test('a version that the API does not take any more is replaced', () => {
  pretendBrowser();
  lookAgain(createQueries(), refuse('update_required'));
  expect(loadNewVersion).toHaveBeenCalledOnce();
});

test('a page says after ten seconds at most why it is empty', () => {
  pretendBrowser();
  const { retry } = createQueries().getDefaultOptions().queries ?? {};
  if (typeof retry !== 'function') throw new Error('No rule');
  const again = (waitMs: number) =>
    retry(0, refuse('too_many_requests', 'GET /v1/listings', waitMs));
  expect(again(10_000)).toBe(true);
  expect(again(10_001)).toBe(false);
});

/** What a page says about payments, right after the start. */
function saysPayments(kept: Record<string, string>): string {
  pretendBrowser(kept);
  const Page = () => (usePayments() ? 'yes' : 'no');
  const never = (() => new Promise(() => {})) as Call;
  const services = { app: {}, auth: createAuth({ url: '', key: '' }), call: never } as Services; // no more is read
  return renderToStaticMarkup(
    createElement(
      ServicesContext,
      { value: services },
      createElement(QueryClientProvider, { client: createQueries() }, createElement(Page)),
    ),
  );
}

test('nobody reads about payments before the API has said once that there are any', () => {
  expect(saysPayments({})).toBe('no');
  const saysAfter = (onlinePayments: boolean, api = API_VERSION) =>
    saysPayments({ settings: JSON.stringify({ api, answer: { onlinePayments } }) });
  expect(saysAfter(false)).toBe('no');
  expect(saysAfter(true)).toBe('yes');
  // What another version has said is not read: something new could be missing in it.
  expect(saysAfter(true, '0.9.0')).toBe('no');
});

test('the settings stay on the phone for the next start', async () => {
  const kept = pretendBrowser();
  const load = (route: Route) =>
    createQueries().fetchQuery({ queryKey: [route, {}], queryFn: async () => ({ of: route }) });
  await load('GET /v1/settings');
  await load('GET /v1/deals');
  expect(kept).toEqual({
    settings: JSON.stringify({ api: API_VERSION, answer: { of: 'GET /v1/settings' } }),
  });
});
