import { afterEach, expect, test, vi } from 'vitest';

import { createAuth } from '../src/auth/session.ts';

afterEach(() => vi.unstubAllGlobals());

const HOUR = 3_600_000;
function setUp(answers: Response[]) {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    return answers.shift() ?? Response.error();
  });
  let time = 0;
  const auth = createAuth({ url: '', key: '', storage, now: () => time });
  return { auth, asked, pass: (ms: number) => (time += ms) };
}
const session = (name: string) =>
  Response.json({
    access_token: name,
    refresh_token: `${name} again`,
    expires_in: 3600,
    user: { id: 'u' },
  });

test('renews after half of the time, once for everybody who asks', async () => {
  const { auth, asked, pass } = setUp([session('one'), session('two')]);
  await auth.signIn('a@example.com', 'secret');
  pass(HOUR / 2 - 1);
  await expect(auth.token()).resolves.toBe('one');
  expect(asked).toHaveLength(1);
  pass(1);
  await expect(Promise.all([auth.token(), auth.token(), auth.token()])).resolves.toEqual([
    'one',
    'one',
    'one',
  ]);
  await vi.waitFor(() => expect(auth.read()?.accessToken).toBe('two'));
  expect(asked).toHaveLength(2);
});

test('a refused renewal is no sign-out: too many people, or no Wi-Fi', async () => {
  const { auth, pass } = setUp([
    session('one'),
    Response.json({ error_code: 'over_request_rate_limit' }, { status: 429 }),
    Response.json({ error_code: 'refresh_token_not_found' }, { status: 400 }),
  ]);
  await auth.signIn('a@example.com', 'secret');
  pass(HOUR + 1);
  await expect(auth.token()).rejects.toMatchObject({ status: 429 });
  expect(auth.read()?.accessToken).toBe('one');
  await expect(auth.token()).resolves.toBeUndefined(); // the server has forgotten this sign-in
});
