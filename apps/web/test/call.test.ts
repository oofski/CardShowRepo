import { afterEach, expect, test, vi } from 'vitest';

import { ApiError, createCall } from '../src/api/call.ts';
import { now } from '../src/api/clock.ts';
import { refusalText } from '../src/api/refusals.ts';
import { isUnclear, mayPass, ONCE, notThere, repeat, waitBefore } from '../src/api/repeat.ts';
import { AuthError } from '../src/auth/session.ts';
import { API } from './api-document.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const refusal = (status: number, code: string, headers = {}) =>
  Response.json({ error: { code, message: 'Words', requestId: 'r' } }, { status, headers });

function setUp(answers: (Response | Error)[], tokens: (string | undefined | Error)[] = []) {
  const sent: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    sent.push({ url: url.href, init });
    const answer = answers.shift() ?? new Error('Nothing is prepared');
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const token = vi.fn<(refused?: string) => Promise<string | undefined>>(async () => {
    const next = tokens.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  const call = createCall({ apiUrl: 'https://api.example.com', token });
  return { call, sent, token };
}
const headerOf = ({ init }: { init: RequestInit }) => new Headers(init.headers);

test('fills in the address, and sends the token on public routes too', async () => {
  const { call, sent } = setUp([Response.json({ listings: [] }), Response.json({})], ['t', 't']);
  await call('GET /v1/listings', { query: { q: 'psa 10 & more', cardId: undefined, limit: 24 } });
  await call('GET /v1/booths/{boothId}', { path: { boothId: 'a/../b' } });
  expect(sent.map(({ url }) => url)).toEqual([
    'https://api.example.com/v1/listings?q=psa+10+%26+more&limit=24',
    'https://api.example.com/v1/booths/a%2F..%2Fb',
  ]);
  expect(sent.map((one) => headerOf(one).get('authorization'))).toEqual(['Bearer t', 'Bearer t']);
  expect(headerOf(sent[0] ?? { init: {} }).has('content-type')).toBe(false);
});

test('sends JSON, and a list of cards as it is', async () => {
  const { call, sent } = setUp([Response.json({}), Response.json({})]);
  await call('POST /v1/threads', { body: { itemId: 'i', body: 'Hello' } });
  await call('POST /v1/items/import', { body: 'Player,Year\nVale,2024' });
  expect(sent.map(({ init }) => init.body)).toEqual([
    '{"itemId":"i","body":"Hello"}',
    'Player,Year\nVale,2024',
  ]);
  expect(sent.map((one) => headerOf(one).get('content-type'))).toEqual([
    'application/json',
    'text/csv',
  ]);
});

test('a refused token is renewed once', async () => {
  const again = setUp([refusal(401, 'sign_in_required'), Response.json({ id: 'me' })], ['1', '2']);
  await expect(again.call('GET /v1/me')).resolves.toEqual({ id: 'me' });
  expect(again.token.mock.calls).toEqual([[], ['1']]);

  const over = setUp(
    [refusal(401, 'sign_in_required'), refusal(401, 'sign_in_required')],
    ['1', '2'],
  );
  await expect(over.call('GET /v1/me')).rejects.toMatchObject({ code: 'sign_in_required' });
  expect(over.sent).toHaveLength(2);

  const gone = setUp([refusal(401, 'sign_in_required')], ['1', undefined]);
  await expect(gone.call('GET /v1/me')).rejects.toMatchObject({ code: 'sign_in_required' });
  expect(gone.sent).toHaveLength(1);
});

test('a sign-in that cannot be renewed now is no connection, or a server that is away. Never a sign-out', async () => {
  const offline = setUp([refusal(401, 'sign_in_required')], ['1', new AuthError(0, 'offline')]);
  await expect(offline.call('GET /v1/me')).rejects.toMatchObject({ status: 0, code: 'offline' });
  const away = setUp(
    [refusal(401, 'sign_in_required')],
    ['1', new AuthError(429, 'over_request_rate_limit', 40_000)],
  );
  await expect(away.call('GET /v1/me')).rejects.toMatchObject({
    status: 503,
    code: 'unavailable',
    waitMs: 40_000,
  });
});

test('when the sign-in was refused and cannot be renewed, it is clear that nothing was done', async () => {
  for (const status of [0, 429, 500]) {
    const { call } = setUp([refusal(401, 'sign_in_required')], ['1', new AuthError(status, 'x')]);
    const error: unknown = await call('GET /v1/me').catch((reason: unknown) => reason);
    if (!(error instanceof ApiError)) throw new Error('No refusal');
    expect({ unclear: isUnclear(error), pass: mayPass(error) }).toEqual({
      unclear: false,
      pass: true,
    });
  }
  // So it goes out again, also when a second one would be a mistake.
  const undone = new ApiError(MAKES_NEW, 503, {}, undefined, true);
  expect(waitBefore(undone, 0)).toBeDefined();
  expect(waitBefore(new ApiError(MAKES_NEW, 503), 0)).toBeUndefined();
  // Nobody reads then that it may have arrived.
  const text = (isUndone: boolean) =>
    refusalText(MAKES_NEW, new ApiError(MAKES_NEW, 0, {}, undefined, isUndone)).text;
  expect(text(false)).toContain('We do not know');
  expect(text(true)).toContain('No connection');
});

test('says what came back: nothing, something of others, or a refusal', async () => {
  const { call } = setUp([
    new TypeError('Failed to fetch'),
    new Response('<h1>Welcome to our Wi-Fi</h1>'),
    new Response('<h1>Bad gateway</h1>', { status: 502 }),
    Response.json({ error: 'Bad gateway' }, { status: 502 }),
    refusal(429, 'too_many_requests', { 'retry-after': '180' }),
    new Response(null, { status: 204 }),
  ]);
  const ask = () => call('GET /v1/settings').catch((error: unknown) => error);
  await expect(ask()).resolves.toMatchObject({ status: 0, code: 'offline' });
  await expect(ask()).resolves.toMatchObject({ status: 200, code: 'unavailable' });
  await expect(ask()).resolves.toMatchObject({ status: 502, code: 'unavailable' });
  await expect(ask()).resolves.toMatchObject({ status: 502, code: 'unavailable' });
  const refused = await ask();
  expect(refused).toBeInstanceOf(ApiError);
  expect(refused).toMatchObject({
    route: 'GET /v1/settings',
    status: 429,
    code: 'too_many_requests',
    requestId: 'r',
    waitMs: 180_000,
  });
  await expect(ask()).resolves.toBeNull();
});

test('gives up when nobody answers, and when the page does not need it any more', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', (_url: URL, { signal }: RequestInit) => {
    const { promise, reject } = Promise.withResolvers<Response>();
    signal?.addEventListener('abort', () => reject(new DOMException('Over', 'AbortError')));
    return promise;
  });
  const call = createCall({ apiUrl: 'https://api.example.com', token: async () => undefined });
  const caught = (error: unknown) => error;
  const slow = call('GET /v1/settings').catch(caught);
  await vi.advanceTimersByTimeAsync(20_000);
  await expect(slow).resolves.toMatchObject({ code: 'offline' });
  const page = new AbortController();
  const left = call('GET /v1/settings', {}, { signal: page.signal }).catch(caught);
  await vi.advanceTimersByTimeAsync(1);
  page.abort();
  await expect(left).resolves.toMatchObject({ name: 'AbortError' });
});

test('counts with the clock of the API when that of the phone is wrong', async () => {
  const theirs = Date.now() + 24 * 3_600_000;
  const headers = { date: new Date(theirs).toUTCString() };
  const { call } = setUp([
    Response.json({}, { headers }),
    Response.json({}),
    Response.json({}, { headers: { date: new Date().toUTCString() } }),
  ]);
  await call('GET /v1/settings');
  expect(Math.abs(now() - theirs)).toBeLessThan(5_000);
  await call('GET /v1/settings'); // a browser may not read it, and then what we know stays
  expect(Math.abs(now() - theirs)).toBeLessThan(5_000);
  await call('GET /v1/settings');
  expect(Math.abs(now() - Date.now())).toBeLessThan(5);
});

test('does not think that the clock is wrong when the phone has slept before it read an answer', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', async () => {
    const headers = { date: new Date().toUTCString() };
    vi.setSystemTime(Date.now() + 3 * 3_600_000);
    return Response.json({}, { headers });
  });
  const call = createCall({ apiUrl: 'https://api.example.com', token: async () => undefined });
  await call('GET /v1/settings');
  expect(now()).toBe(Date.now());
});

const error = (
  route: ConstructorParameters<typeof ApiError>[0],
  status: number,
  code?: string,
  wait?: number,
) => new ApiError(route, status, code === undefined ? {} : { code }, wait);
const READ = 'GET /v1/deals';
const WRITE = 'POST /v1/items/{itemId}/offers';
const MAKES_NEW = 'POST /v1/shows';

test.each([
  ['no answer', error(READ, 0), true],
  ['no answer to a write with a clientId', error(WRITE, 0), true],
  ['no answer to something that makes a new one each time', error(MAKES_NEW, 0), false],
  ['a page of others', error(WRITE, 502), true],
  ['a page of others that says yes', error(WRITE, 200), true],
  ['the same for something that makes a new one', error(MAKES_NEW, 502), false],
  ['too busy', error(WRITE, 503, 'unavailable', 2_000), true],
  ['too busy, after making a new one perhaps', error(MAKES_NEW, 503, 'unavailable', 2_000), false],
  ['too often', error(WRITE, 429, 'too_many_requests', 60_000), true],
  ['too often, so nothing was made', error(MAKES_NEW, 429, 'too_many_requests', 5_000), true],
  ['too often for a long time', error(WRITE, 429, 'too_many_requests', 61_000), false],
  ['a mistake of ours while reading', error(READ, 500, 'internal_error'), true],
  ['a mistake of ours while writing', error(WRITE, 500, 'internal_error'), false],
  ['a clear no', error(WRITE, 409, 'offer_open'), false],
  ['signed out', error(READ, 401, 'sign_in_required'), false],
])('sends again after: %s', (_, reason, again) => {
  expect(waitBefore(reason, 0) !== undefined).toBe(again);
  expect(waitBefore(reason, 3)).toBeUndefined();
});

test('waits longer each time, or as long as the API says', () => {
  for (const [tries, least, most] of [
    [0, 500, 1_500],
    [1, 1_000, 3_000],
    [2, 2_000, 6_000],
  ] as const) {
    const wait = waitBefore(error(READ, 0), tries) ?? 0;
    expect(wait).toBeGreaterThanOrEqual(least);
    expect(wait).toBeLessThanOrEqual(most);
  }
  expect(waitBefore(error(READ, 503, 'unavailable', 7_000), 2)).toBe(7_000);
});

test('does not try again while the phone itself says that it has no connection', () => {
  vi.stubGlobal('navigator', { onLine: false });
  expect(waitBefore(error(READ, 0), 0)).toBeUndefined();
  expect(waitBefore(error(READ, 502), 0)).toBeDefined();
});

/** What the API itself says about repeating. */
test('everything that is sent again changes nothing the second time', () => {
  expect([...ONCE].filter((route) => !(route in API.routes))).toEqual([]);
  const takesId = Object.entries(API.routes).filter(([, { body }]) => body.includes('clientId'));
  expect(takesId.length).toBeGreaterThan(5);
  expect(takesId.filter(([route]) => ONCE.has(route as never))).toEqual([]);
});

test('sends the same thing until it works, and says until when it waits', async () => {
  vi.useFakeTimers();
  const answers = [error(WRITE, 0), error(WRITE, 503, 'unavailable', 4_000)];
  const waits: (number | undefined)[] = [];
  const send = vi.fn<() => Promise<string>>(async () => {
    const next = answers.shift();
    if (next !== undefined) throw next;
    return 'done';
  });
  const work = repeat(send, (wait) => waits.push(wait && wait.goesOnAt - Date.now()));
  await vi.advanceTimersByTimeAsync(1_500);
  await vi.advanceTimersByTimeAsync(4_000);
  await expect(work).resolves.toBe('done');
  expect(send).toHaveBeenCalledTimes(3);
  expect(waits).toEqual([expect.any(Number), undefined, 4_000, undefined]);
});

test('three times more at most', async () => {
  vi.useFakeTimers();
  const send = vi.fn<() => Promise<string>>(async () => {
    throw error(WRITE, 0);
  });
  const work = repeat(send).catch((reason: unknown) => reason);
  await vi.advanceTimersByTimeAsync(60_000);
  await expect(work).resolves.toMatchObject({ code: 'offline' });
  expect(send).toHaveBeenCalledTimes(4);
});

test('an offer does not go out by itself an hour later, when somebody unlocks the phone', async () => {
  vi.useFakeTimers();
  const send = vi.fn<() => Promise<string>>(async () => {
    throw error(WRITE, 0);
  });
  const work = repeat(send).catch((reason: unknown) => reason);
  await vi.advanceTimersByTimeAsync(0);
  vi.setSystemTime(Date.now() + 3_600_000); // the timers of a page stand still while the phone sleeps
  await vi.advanceTimersByTimeAsync(2_000);
  await expect(work).resolves.toMatchObject({ code: 'offline' });
  expect(send).toHaveBeenCalledOnce();
});

test('after a conflict of versions: was it our own change?', () => {
  const now = {
    priceCents: 40_000,
    serial: null,
    slab: { grader: 'PSA', grade: '10' },
    version: 4,
  };
  expect(notThere({ priceCents: 40_000, slab: { grader: 'PSA', grade: '10' } }, now)).toEqual([]);
  expect(notThere({ priceCents: 38_000, serial: null }, now)).toEqual(['priceCents']);
  expect(notThere({ priceCents: 40_000, version: undefined }, now)).toEqual([]);
});
