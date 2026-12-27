import { QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, test, vi } from 'vitest';

import { ApiError, type Call, type Route } from '../src/api/call.ts';
import { createQueries, lookAgain } from '../src/api/queries.ts';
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
  const load = vi.spyOn(queries, 'invalidateQueries').mockResolvedValue();
  lookAgain(queries, refuse(code));
  expect(load.mock.calls).toEqual(route === undefined ? [] : [[{ queryKey: [route] }]]);
  // Its own refusal is no reason to ask the same again, or it never ends.
  load.mockClear();
  if (route !== undefined) lookAgain(queries, refuse(code, route as Route));
  expect(load).not.toHaveBeenCalled();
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
