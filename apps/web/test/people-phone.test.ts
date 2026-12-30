import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { ApiError, type Call } from '../src/api/call.ts';
import { placeOf } from '../src/offline/install.ts';
import { dropDevice, lookAfterDevice, stopPush } from '../src/offline/push.ts';
import { pretendBrowser } from './browser.ts';

const ROUTE = 'DELETE /v1/me/devices/{deviceId}';
const KEY = 'our key';
const DAY = 24 * 60 * 60_000;
const device = { id: 'd1', endpoint: 'https://push/one', pushKey: KEY, sentAt: Date.now() };

/** What happened to the address of the browser, and what the API was told. */
let did: string[] = [];
let subscription: { endpoint: string } | null = null;
let permission = 'granted';
let refusal: ApiError | undefined;
const call = vi.fn<(route: string) => Promise<unknown>>(async (route) => {
  did.push(route.split(' ')[0] ?? '');
  if (refusal !== undefined) throw refusal;
  return { id: 'd2' };
}) as unknown as Call; // the two routes that push.ts asks

let kept: Record<string, string> = {};
const signIn = (own: object | undefined) => {
  kept = pretendBrowser({
    session: JSON.stringify({ userId: 'sam' }),
    ...(own && { 'u:sam:device': JSON.stringify(own) }),
  });
};
const keptDevice = () => JSON.parse(kept['u:sam:device'] ?? 'null') as unknown;

beforeEach(() => {
  did = [];
  subscription = { endpoint: device.endpoint };
  permission = 'granted';
  refusal = undefined;
  const withMethods = () =>
    subscription && {
      ...subscription,
      unsubscribe: async () => {
        did.push('unsubscribe');
        subscription = null;
        return true;
      },
      toJSON: () => ({ ...subscription, keys: { p256dh: 'p', auth: 'a' } }),
    };
  const pushManager = {
    getSubscription: async () => withMethods(),
    subscribe: async () => {
      did.push('subscribe');
      subscription ??= { endpoint: 'https://push/two' };
      return withMethods();
    },
  };
  const registration = {
    pushManager,
    getNotifications: async () => [{ close: () => did.push('close') }],
  };
  vi.stubGlobal('navigator', {
    serviceWorker: {
      register: async () => registration,
      ready: Promise.resolve(registration),
      getRegistration: async () => registration,
    },
  });
  vi.stubGlobal('Notification', {
    get permission() {
      return permission;
    },
  });
  signIn(device);
});
afterEach(() => vi.unstubAllGlobals());

test('at the sign-out the API forgets this phone, also when it had forgotten it before', async () => {
  await dropDevice(call);
  expect(call).toHaveBeenLastCalledWith(ROUTE, { path: { deviceId: 'd1' } }, { keepalive: true });
  expect(did).toEqual(['DELETE']);

  refusal = new ApiError(ROUTE, 404, { code: 'not_found' });
  await expect(dropDevice(call)).resolves.toBeUndefined();
  refusal = new ApiError(ROUTE, 0);
  await expect(dropDevice(call)).rejects.toThrow(refusal);

  did = [];
  signIn(undefined); // they have never asked for news
  await dropDevice(call);
  expect(did).toEqual([]);
});

test('the browser gives its address back, and takes away what it still shows', async () => {
  await stopPush();
  expect(did).toEqual(['close', 'unsubscribe']);
  await stopPush();
  vi.stubGlobal('navigator', {}); // an old browser
  await stopPush();
  vi.stubGlobal('navigator', { serviceWorker: { getRegistration: async () => ({}) } }); // Safari without the app
  await stopPush();
  expect(did).toEqual(['close', 'unsubscribe', 'close']);
});

test('at each start: an address that nobody here has asked for ends', async () => {
  signIn(undefined);
  await lookAfterDevice(call, KEY);
  expect(did).toEqual(['close', 'unsubscribe']);
});

test('at each start: nothing is sent as long as the API knows it all', async () => {
  await lookAfterDevice(call, KEY);
  permission = 'denied';
  subscription = null;
  await lookAfterDevice(call, KEY);
  await lookAfterDevice(call, null); // switched off at the server
  expect(did).toEqual([]);
});

test.each([
  ['the address has changed', () => (subscription = { endpoint: 'https://push/two' }), KEY],
  ['the address has gone', () => (subscription = null), KEY],
  [
    'the API was not told for a week',
    () => signIn({ ...device, sentAt: Date.now() - 7 * DAY }),
    KEY,
  ],
  ['the API has a new key', () => {}, 'another key'],
])('at each start: %s, so the API is told', async (_what, change, pushKey) => {
  change();
  await lookAfterDevice(call, pushKey);
  const isNewKey = pushKey !== KEY;
  expect(did).toEqual([...(isNewKey ? ['unsubscribe'] : []), 'subscribe', 'POST']);
  expect(keptDevice()).toEqual({
    id: 'd2',
    endpoint: subscription?.endpoint,
    pushKey,
    sentAt: expect.closeTo(Date.now(), -4) as unknown,
  });
});

test('while testing the phone stays on the real news, whatever the test person has', async () => {
  // The start of a page, and the switch from the test buyer to the test seller.
  signIn(device);
  kept['testing'] = JSON.stringify({ by: 'sam', side: 'buyer', buyer: 'b', since: Date.now() });
  vi.stubGlobal('location', { hash: '' });
  vi.resetModules();
  const push = await import('../src/offline/push.ts');
  await push.lookAfterDevice(call, KEY);
  await push.lookAfterDevice(call, null);
  await push.stopPush();
  await push.dropDevice(call);
  expect(did).toEqual([]);
  expect(keptDevice()).toEqual(device);
});

const SAFARI = 'Version/18.5 Mobile/15E148 Safari/604.1';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15';
const MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.5 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko)';
test.each([
  ['Safari', `${IPHONE} (KHTML, like Gecko) ${SAFARI}`, 5, 'by_hand', 'iphone'],
  [
    'Chrome on an iPhone',
    `${IPHONE} CriOS/140.0 Mobile/15E148 Safari/604.1`,
    5,
    'by_hand',
    'iphone',
  ],
  ['Instagram', `${IPHONE} Mobile/22F76 Instagram 390.0 (iPhone15,2)`, 5, 'elsewhere', 'iphone'],
  [
    'Facebook',
    `${IPHONE} Mobile/22F76 [FBAN/FBIOS;FBAV/520.0] Safari/604.1`,
    5,
    'elsewhere',
    'iphone',
  ],
  ['an iPad', MAC, 5, 'by_hand', 'iphone'],
  ['a Mac', MAC, 0, 'by_hand', 'other'],
  ['Chrome', `${ANDROID} Chrome/140.0.0.0 Mobile Safari/537.36`, 5, 'by_hand', 'other'],
  [
    'a page inside of another app',
    `${ANDROID.replace('K)', 'K; wv)')} Version/4.0 Chrome/140.0 Mobile Safari/537.36`,
    5,
    'elsewhere',
    'other',
  ],
])('the app is open in %s', (_where, userAgent, touchPoints, state, phone) => {
  expect(placeOf(userAgent, touchPoints)).toEqual({ state, phone });
});
