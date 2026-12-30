import { setImmediate } from 'node:timers/promises';

import {
  environmentManager,
  focusManager,
  onlineManager,
  QueryClientProvider,
  QueryObserver,
} from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';

import { ApiError, type Call, type Route } from '../src/api/call.ts';
import { askAgain, createQueries, loadChanged, lookAgain } from '../src/api/queries.ts';
import { pauseOf, watching } from '../src/api/use-answer.ts';
import { createAuth } from '../src/auth/session.ts';
import { KEPT_SINCE } from '../src/kept.ts';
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

test.each([
  ['GET /v1/deals', true],
  ['GET /v1/sales', true],
  ['GET /v1/threads', true],
  ['GET /v1/follows', false],
] as const)('when %s has changed, what waits on Home has too: %s', async (route, isToo) => {
  pretendBrowser();
  const queries = createQueries();
  const key = ['GET /v1/me/waiting', {}];
  queries.setQueryData(key, 'known');
  await loadChanged(queries, [route]);
  expect(queries.getQueryState(key)?.isInvalidated).toBe(isToo);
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

/** How often a page looks again by itself in one hour. `answer`: what it gets, for a time in milliseconds. */
async function looksIn(hour: (at: number) => ApiError | undefined, every = 10_000) {
  vi.useFakeTimers({ now: 1_800_000_000_123 });
  pretendBrowser();
  const queries = createQueries();
  const queryKey = ['GET /v1/deals', {}];
  const at: number[] = [];
  const start = Date.now();
  for (let now = 0; now < 3_600_000; now = Date.now() - start) {
    at.push(now);
    const queryFn = async () => {
      const error = hour(now);
      if (error !== undefined) throw error;
      return 'an answer';
    };
    const how = { queryKey, queryFn, retry: false, staleTime: 0, gcTime: Infinity };
    await queries.fetchQuery(how).catch(() => {});
    const query = queries.getQueryCache().find<string, ApiError>({ queryKey });
    if (query === undefined) throw new Error('Nothing was asked');
    vi.setSystemTime(Date.now() + pauseOf(every, query));
  }
  vi.useRealTimers();
  return at;
}
const away = new ApiError('GET /v1/deals', 503, { code: 'unavailable' }, 2_000);

test('while the API is away a page asks ever more seldom, and as before when it is there again', async () => {
  const good = await looksIn(() => undefined);
  expect(good.length).toBeGreaterThan(300);
  for (const from of [0, 60_000]) {
    const bad = await looksIn((at) => (at >= from ? away : undefined));
    const pauses = bad.slice(1).map((at, index) => at - (bad[index] ?? 0));
    expect(Math.min(...pauses)).toBeGreaterThanOrEqual(5_000);
    expect(pauses.at(-1)).toBeGreaterThanOrEqual(240_000);
    expect(bad.length).toBeLessThan(60);
  }
  const short = await looksIn((at) => (at > 60_000 && at < 120_000 ? away : undefined));
  expect(short.length).toBeGreaterThan(290);
});

test('a page asks again when the API wants it, and not all phones do that in the same second', async () => {
  const busy = new ApiError('GET /v1/deals', 429, { code: 'too_many_requests' }, 600_000);
  const at = await looksIn(() => busy);
  expect(at.length).toBeLessThanOrEqual(6);
  const pauses = new Set(
    Array.from({ length: 340 }, (_, phone) => {
      const state = {
        error: busy,
        dataUpdatedAt: 0,
        errorUpdatedAt: phone * 7,
        errorUpdateCount: 1,
      };
      return Math.floor(pauseOf(10_000, { state } as never) / 1_000);
    }),
  );
  expect(Math.min(...pauses)).toBeGreaterThanOrEqual(600);
  expect(pauses.size).toBeGreaterThan(60);
});

/** A page that looks again by itself, on a phone. Gives when it has asked, in milliseconds, and what "Try again" does. */
function openPage(answer: () => ApiError | undefined) {
  vi.useFakeTimers({ now: 1_800_000_000_123 });
  environmentManager.setIsServer(() => false);
  pretendBrowser();
  const queries = createQueries();
  queries.mount(); // from now on it hears when somebody looks at the app
  const queryKey = ['GET /v1/deals', {}];
  const at: number[] = [];
  const start = Date.now();
  const options = {
    queryKey,
    queryFn: async () => {
      at.push(Date.now() - start);
      const error = answer();
      if (error !== undefined) throw error;
      return 'an answer';
    },
    ...watching(10_000, queries, queryKey),
  };
  const page = new QueryObserver<string, ApiError>(queries, options);
  // React draws the page again after each change, and says all of this once more.
  const leave = page.subscribe(() => {
    setTimeout(() => page.setOptions({ ...options }), 0);
  });
  onTestFinished(() => {
    leave();
    queries.unmount();
    focusManager.setFocused(undefined);
    environmentManager.setIsServer(() => true);
    vi.useRealTimers();
  });
  return Object.assign(at, { tryAgain: () => askAgain(queries, queryKey) });
}
const lost = new ApiError('GET /v1/deals', 0);
const busy = new ApiError('GET /v1/deals', 429, { code: 'too_many_requests' }, 2_000);
const HOUR = 3_600_000;

test.each([
  ['the API is away', away, 1],
  ['too many people ask', busy, 1],
  ['nothing gets through', lost, 4],
])(
  '%s for one look after an hour in the pocket: the page does not stay old',
  async (_, error, times) => {
    let bad = 0;
    const at = openPage(() => (bad-- > 0 ? error : undefined));
    await vi.advanceTimersByTimeAsync(60_000);
    /** How long it is old, from the first look after the pocket to the first answer. */
    const oldFor = async () => {
      focusManager.setFocused(false);
      await vi.advanceTimersByTimeAsync(HOUR);
      const before = at.length;
      bad = times;
      focusManager.setFocused(true);
      await vi.advanceTimersByTimeAsync(60_000);
      const [first = 0, ...next] = at.slice(before);
      return (next[times - 1] ?? Infinity) - first;
    };
    // What the API asks for, or four tries and the usual pause.
    expect(await oldFor()).toBeLessThan(times === 1 ? 2_600 : 30_000);
    // It has failed before the pocket, too.
    bad = 4;
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await oldFor()).toBeLessThan(40_000);
  },
);

test.each([
  ['the API is away', away, 30],
  ['too many people ask', busy, 30],
  ['nothing gets through', lost, 100],
])(
  '%s for three hours: a page never asks more than on a good day, and at least every six minutes',
  async (_, error, most) => {
    const good = openPage(() => undefined);
    await vi.advanceTimersByTimeAsync(HOUR);
    let isAway = false;
    const bad = openPage(() => (isAway ? error : undefined));
    await vi.advanceTimersByTimeAsync(60_000);
    isAway = true;
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    const inFirst = (at: number[], ms: number) =>
      at.filter((time) => time >= 60_000 && time < 60_000 + ms).length;
    expect(inFirst(good, HOUR)).toBeGreaterThan(300);
    expect(inFirst(bad, HOUR)).toBeLessThan(most);
    const pauses = bad.slice(1).map((time, index) => time - (bad[index] ?? 0));
    expect(Math.max(...pauses)).toBeGreaterThan(5 * 60_000);
    expect(Math.max(...pauses)).toBeLessThan(6.5 * 60_000);
    isAway = false;
    const before = bad.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(bad.length - before).toBeGreaterThan(20);
    // It is over, so the next failure is a first one again.
    isAway = true;
    await vi.advanceTimersByTimeAsync(20_000);
    isAway = false;
    const again = bad.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(bad.length - again).toBeGreaterThan(2);
  },
);

test.each([1, 3, 6])(
  'the API was away for %i minutes before the pocket: that makes nobody wait after it',
  async (minutes) => {
    let isAway = false;
    let bad = 0;
    const at = openPage(() => (isAway || bad-- > 0 ? away : undefined));
    await vi.advanceTimersByTimeAsync(60_000);
    isAway = true;
    await vi.advanceTimersByTimeAsync(minutes * 60_000);
    isAway = false;
    focusManager.setFocused(false);
    await vi.advanceTimersByTimeAsync(HOUR);
    const before = at.length;
    bad = 1;
    focusManager.setFocused(true);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const [first = 0, next = Infinity] = at.slice(before);
    expect(next - first).toBeLessThan(15_000);
  },
);

test('whoever taps "Try again" again and again does not make the page wait longer', async () => {
  let isAway = false;
  const at = openPage(() => (isAway ? away : undefined));
  await vi.advanceTimersByTimeAsync(60_000);
  isAway = true;
  await vi.advanceTimersByTimeAsync(12_000);
  for (let tap = 0; tap < 8; tap += 1) {
    at.tryAgain().catch(() => {});
    await vi.advanceTimersByTimeAsync(4_000);
  }
  isAway = false;
  const before = at.length;
  await vi.advanceTimersByTimeAsync(15_000);
  expect(at.length).toBeGreaterThan(before);
});

test('phones that were told the same time do not come back in the same second', () => {
  pretendBrowser();
  const { retryDelay } = createQueries().getDefaultOptions().queries ?? {};
  if (typeof retryDelay !== 'function') throw new Error('No rule');
  const waits = Array.from({ length: 340 }, () =>
    retryDelay(0, new ApiError('GET /v1/deals', 503, {}, 8_000)),
  );
  expect(Math.min(...waits)).toBeGreaterThanOrEqual(8_000);
  expect(new Set(waits.map((ms) => Math.floor(ms / 250))).size).toBeGreaterThan(5);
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
  const saysAfter = (onlinePayments: boolean, api = KEPT_SINCE) =>
    saysPayments({ settings: JSON.stringify({ api, answer: { onlinePayments } }) });
  expect(saysAfter(false)).toBe('no');
  expect(saysAfter(true)).toBe('yes');
  // What a version has said that is too old for the app is not read: something could be missing in it.
  expect(saysAfter(true, '0.9.0')).toBe('no');
});

test('the settings stay on the phone for the next start', async () => {
  const kept = pretendBrowser();
  const load = (route: Route) =>
    createQueries().fetchQuery({ queryKey: [route, {}], queryFn: async () => ({ of: route }) });
  await load('GET /v1/settings');
  await load('GET /v1/deals');
  expect(kept).toEqual({
    settings: JSON.stringify({ api: KEPT_SINCE, answer: { of: 'GET /v1/settings' } }),
  });
});

test('an app that was opened without a connection asks again as soon as there is one', async () => {
  pretendBrowser();
  onTestFinished(() => onlineManager.setOnline(true));
  vi.stubGlobal('navigator', { onLine: false });
  const queries = createQueries();
  queries.mount();
  onTestFinished(() => queries.unmount());
  let asked = 0;
  const observer = new QueryObserver(queries, {
    queryKey: ['GET /v1/follows', {}],
    queryFn: () => {
      asked += 1;
      if (asked === 1) throw new ApiError('GET /v1/follows', 0);
      return Promise.resolve('here');
    },
  });
  onTestFinished(observer.subscribe(() => {}));
  await vi.waitFor(() => {
    expect(observer.getCurrentResult().status).toBe('error');
  });
  onlineManager.setOnline(true); // what the library does when the browser says so
  await vi.waitFor(() => {
    expect(observer.getCurrentResult().data).toBe('here');
  });
  expect(asked).toBe(2);
});
