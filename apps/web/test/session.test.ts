import { readFile } from 'node:fs/promises';

import { afterEach, expect, test, vi } from 'vitest';

import { createCall } from '../src/api/call.ts';
import { createAuth } from '../src/auth/session.ts';
import { authText } from '../src/auth/texts.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
type Answer = Response | Error | (() => Promise<Response>);

function setUp() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
  const answers: Answer[] = [];
  const asked: { url: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (url: string, { body }: { body?: string }) => {
    asked.push({ url, body: body === undefined ? undefined : (JSON.parse(body) as unknown) });
    const answer = answers.shift() ?? new Error('Nothing is prepared');
    if (answer instanceof Error) throw answer;
    return typeof answer === 'function' ? answer() : answer;
  });
  let time = DAY;
  const openTab = () => createAuth({ url: '', key: '', storage, now: () => time });
  const auth = openTab();
  auth.take({ access_token: 'one', refresh_token: 'r1', expires_in: 3_600, user: { id: 'u' } });
  return { auth, openTab, storage, answers, asked, pass: (ms: number) => void (time += ms) };
}
const tokens = (name: string, refresh: string) =>
  Response.json({
    access_token: name,
    refresh_token: refresh,
    expires_in: 3_600,
    user: { id: 'u' },
  });
const refused = (status: number, error_code: string) => Response.json({ error_code }, { status });
const NO_CONNECTION = new TypeError('Failed to fetch');

test('a phone without room for the sign-in does not use up the code', async () => {
  const { auth, answers, asked, storage } = setUp();
  const { setItem } = storage;
  storage.setItem = () => {
    throw new DOMException('No room', 'QuotaExceededError');
  };
  const to = { email: 'sam@example.com' };
  for (const how of ['confirmCode', 'confirmContact'] as const) {
    await expect(auth[how](to, '12345678')).rejects.toMatchObject({ code: 'no_room' });
  }
  expect(asked).toHaveLength(0);
  expect(authText({ code: 'no_room' })).toContain('no room');
  storage.setItem = setItem;
  answers.push(tokens('two', 'r2'));
  await auth.confirmCode(to, '12345678');
  expect(auth.read()?.accessToken).toBe('two');
});

test('renews after half of the time, once for everybody who asks', async () => {
  const { auth, openTab, answers, asked, pass } = setUp();
  const other = openTab();
  pass(HOUR / 2 - 1);
  await expect(auth.token()).resolves.toBe('one');
  expect(asked).toHaveLength(0);
  pass(1);
  answers.push(tokens('two', 'r2'));
  await expect(Promise.all([auth.token(), other.token(), auth.token()])).resolves.toEqual([
    'one',
    'one',
    'one',
  ]);
  await vi.waitFor(() => expect(auth.read()?.accessToken).toBe('two'));
  expect(asked).toEqual([
    { url: '/token?grant_type=refresh_token', body: { refresh_token: 'r1' } },
  ]);
});

test('two tabs that were asleep for a day renew once, and both get the new one', async () => {
  const { auth, openTab, answers, asked, pass } = setUp();
  const other = openTab();
  pass(DAY);
  answers.push(tokens('two', 'r2'));
  await expect(Promise.all([auth.token(), other.token()])).resolves.toEqual(['two', 'two']);
  expect(asked).toHaveLength(1);
});

test('an answer that got lost: the same one is asked again', async () => {
  const { auth, answers, asked, pass } = setUp();
  pass(DAY);
  answers.push(NO_CONNECTION, tokens('two', 'r2'));
  await expect(auth.token()).resolves.toBe('one');
  pass(6_000);
  await expect(auth.token()).resolves.toBe('two');
  expect(asked.map(({ body }) => body)).toEqual([{ refresh_token: 'r1' }, { refresh_token: 'r1' }]);
});

test('Supabase is away for an hour, and nobody is signed out', async () => {
  const { auth, answers, asked, pass } = setUp();
  pass(HOUR + 1);
  for (let minutes = 0; minutes < 60; minutes += 3) {
    answers.push(new Response('<h1>502</h1>', { status: 502 }));
    // It still goes out. Public pages do not need a good one.
    await expect(auth.token()).resolves.toBe('one');
    // The API has refused it. That is no reason to sign in again.
    await expect(auth.token('one')).rejects.toMatchObject({ status: 502 });
    pass(3 * 60_000);
  }
  expect(asked).toHaveLength(20); // and not one for each request of the app
  answers.push(tokens('two', 'r2'));
  await expect(auth.token()).resolves.toBe('two');
});

test.each([
  [429, 'over_request_rate_limit'],
  [500, 'unexpected_failure'],
  [504, 'request_timeout'],
  [400, 'validation_failed'],
  [403, 'unknown'],
])('%i %s is no sign-out', async (status, code) => {
  const { auth, answers, pass } = setUp();
  pass(DAY);
  answers.push(refused(status, code));
  await expect(auth.token('one')).rejects.toMatchObject({ status, code });
  expect(auth.read()?.userId).toBe('u');
});

/** What the API says to a token. `issue`: signed_out when the owner has ended the sign-in. */
const noToApi = (issue?: string) => {
  const error = { code: 'sign_in_required', message: 'Words', requestId: 'r' };
  const details = [{ path: '/authorization', issue }];
  return Response.json({ error: issue ? { ...error, details } : error }, { status: 401 });
};
const API = 'https://api.example.com';

test('a sign-in that its owner has ended is forgotten, also when the server would renew it', async () => {
  const { auth, answers, asked } = setUp();
  const call = createCall({ apiUrl: API, token: auth.token });
  answers.push(noToApi('signed_out'));
  await expect(call('GET /v1/me')).rejects.toMatchObject({ code: 'sign_in_required' });
  expect(auth.read()).toBeUndefined();
  expect(asked).toHaveLength(1);
});

test('and so is one that was away for so long that its token was too old', async () => {
  const { auth, answers } = setUp();
  const call = createCall({ apiUrl: API, token: auth.token });
  answers.push(noToApi(), tokens('two', 'r2'), noToApi('signed_out'));
  await expect(call('GET /v1/me')).rejects.toMatchObject({ code: 'sign_in_required' });
  expect(auth.read()).toBeUndefined();
});

test('an API that refuses every token signs nobody out', async () => {
  const { auth, answers } = setUp();
  const call = createCall({ apiUrl: API, token: auth.token });
  answers.push(noToApi(), tokens('two', 'r2'), noToApi());
  await expect(call('GET /v1/me')).rejects.toMatchObject({ code: 'sign_in_required' });
  expect(auth.read()?.accessToken).toBe('two');
});

test('whoever has signed in again meanwhile stays, and the request goes out as them', async () => {
  const { auth, openTab, answers } = setUp();
  const call = createCall({ apiUrl: API, token: auth.token });
  const next = {
    access_token: 'new',
    refresh_token: 'r9',
    expires_in: 3_600,
    user: { id: 'u' },
  };
  answers.push(
    async () => {
      openTab().take(next); // in another tab, while this one waits
      return noToApi('signed_out');
    },
    Response.json({ id: 'me' }),
  );
  await expect(call('GET /v1/me')).resolves.toEqual({ id: 'me' });
  expect(auth.read()?.accessToken).toBe('new');
});

test.each([
  'refresh_token_not_found',
  'refresh_token_already_used',
  'session_not_found',
  'session_expired',
  'user_not_found',
  'user_banned',
])('%s ends the sign-in', async (code) => {
  const { auth, answers, pass } = setUp();
  const heard = vi.fn<() => void>();
  vi.stubGlobal('addEventListener', () => {});
  auth.subscribe(heard);
  pass(DAY);
  answers.push(refused(400, code));
  await expect(auth.token()).resolves.toBeUndefined();
  expect(auth.read()).toBeUndefined();
  expect(heard).toHaveBeenCalledOnce();
});

test('the page of a hotel in place of an answer changes nothing', async () => {
  const { auth, answers, pass } = setUp();
  pass(DAY);
  answers.push(new Response('<h1>Welcome to our Wi-Fi</h1>'));
  await expect(auth.token('one')).rejects.toMatchObject({ status: 503 });
  expect(auth.read()?.refreshToken).toBe('r1');
});

test('whoever leaves while a renewal is on its way stays away', async () => {
  const { auth, openTab, answers, pass } = setUp();
  const other = openTab();
  pass(DAY);
  let answer = (_response: Response) => {};
  answers.push(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const asking = auth.token();
  await vi.waitFor(() => expect(answers).toHaveLength(0));
  other.forget();
  answer(tokens('two', 'r2'));
  await expect(asking).resolves.toBeUndefined();
  expect(other.read()).toBeUndefined();
});

test('and so does somebody new who has signed in instead', async () => {
  const { auth, openTab, answers, pass } = setUp();
  pass(DAY);
  let answer = (_response: Response) => {};
  answers.push(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const asking = auth.token();
  await vi.waitFor(() => expect(answers).toHaveLength(0));
  openTab().take({
    access_token: 'other',
    refresh_token: 'other',
    expires_in: 3_600,
    user: { id: 'v' },
  });
  answer(refused(400, 'refresh_token_not_found'));
  await asking;
  expect(auth.read()).toMatchObject({ userId: 'v', accessToken: 'other' });
});

test('a clock that is a day ahead only renews early, and one that is a day behind does not stop it', async () => {
  const { auth, answers, pass } = setUp();
  pass(DAY);
  answers.push(tokens('two', 'r2'));
  await expect(auth.token()).resolves.toBe('two');
  // Somebody has corrected the clock. The API says that the token is too old, whatever the clock says.
  pass(-DAY);
  answers.push(tokens('three', 'r3'));
  await expect(auth.token('two')).resolves.toBe('three');
  // The same in the middle of a pause.
  answers.push(NO_CONNECTION);
  await expect(auth.token('three')).rejects.toMatchObject({ status: 0 });
  pass(-DAY);
  answers.push(tokens('four', 'r4'));
  await expect(auth.token('three')).resolves.toBe('four');
});

test('a tab that the phone has frozen does not hold up the others for ever', async () => {
  const { auth, answers, pass } = setUp();
  let end = () => {};
  const isFrozen = new Promise<void>((resolve) => {
    end = resolve;
  });
  const frozen = navigator.locks.request('session', () => isFrozen);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    if (ms === 20_000) setTimeout(() => controller.abort(new Error('Too long')), 10);
    return controller.signal;
  });
  pass(DAY);
  answers.push(tokens('two', 'r2'));
  await expect(auth.token()).resolves.toBe('two');
  end();
  await frozen;
});

test('signs in with a code, and adds a second contact', async () => {
  const { auth, answers, asked } = setUp();
  answers.push(Response.json({}), tokens('two', 'r2'), Response.json({}), tokens('three', 'r3'));
  await auth.sendCode({ email: 'a@example.com' }, 'proof');
  await auth.confirmCode({ email: 'a@example.com' }, '12345678');
  await auth.addContact({ phone: '+12025550100' });
  await auth.confirmContact({ phone: '+12025550100' }, '123456');
  expect(asked).toEqual([
    {
      url: '/otp',
      body: {
        email: 'a@example.com',
        create_user: true,
        gotrue_meta_security: { captcha_token: 'proof' },
      },
    },
    { url: '/verify', body: { email: 'a@example.com', type: 'email', token: '12345678' } },
    { url: '/user', body: { phone: '+12025550100' } },
    { url: '/verify', body: { phone: '+12025550100', type: 'phone_change', token: '123456' } },
  ]);
  expect(auth.read()?.accessToken).toBe('three');
});

test('ends the sign-in on the server, with a new token when the old one is too old', async () => {
  const { auth, answers, asked, pass } = setUp();
  pass(DAY);
  answers.push(refused(403, 'bad_jwt'), tokens('two', 'r2'), new Response(null, { status: 204 }));
  await auth.endSession();
  expect(asked.map(({ url }) => url)).toEqual([
    '/logout?scope=local',
    '/token?grant_type=refresh_token',
    '/logout?scope=local',
  ]);
  answers.push(NO_CONNECTION);
  await expect(auth.endSession()).rejects.toMatchObject({ status: 0 });
});

test('the page of a hotel is no answer of the sign-in server, also when it says 200', async () => {
  const { auth, answers } = setUp();
  const hotel = () => new Response('<html>Welcome</html>', { status: 200 });
  const no = { status: 503, code: 'unknown' };
  answers.push(hotel(), hotel(), hotel(), hotel());
  await expect(auth.sendCode({ email: 'a@example.com' })).rejects.toMatchObject(no);
  await expect(auth.addContact({ phone: '+12025550100' })).rejects.toMatchObject(no);
  await expect(auth.endSession()).rejects.toMatchObject(no);
  await expect(auth.ask('GET', '/user')).rejects.toMatchObject(no);
});

test('an error of the sign-in says nothing about the person', async () => {
  const { auth, answers } = setUp();
  answers.push(refused(422, 'otp_expired'));
  const error = await auth
    .confirmCode({ email: 'a@example.com' }, '12345678')
    .catch((caught: unknown) => caught);
  expect(error).toMatchObject({ code: 'otp_expired', message: 'otp_expired' });
  expect(JSON.stringify(error)).not.toMatch(/example|1234/);
  expect(await readFile(new URL('../src/auth/session.ts', import.meta.url), 'utf8')).not.toMatch(
    /console/,
  );
});
