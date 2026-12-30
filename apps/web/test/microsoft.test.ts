import { createHash } from 'node:crypto';

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import {
  type Arrival,
  finishMicrosoft,
  startMicrosoft,
  takeArrival,
} from '../src/auth/microsoft.ts';
import { type Auth, AuthError } from '../src/auth/session.ts';

const KEPT_MS = 10 * 60_000;
const APP = 'https://app.example.com';
/** Of this tab. */
let kept = new Map<string, string>();
/** What stands in the address bar. */
let address = '';
/** Every address that the bar has had after the first. */
let written: string[] = [];
beforeEach(() => {
  kept = new Map();
  written = [];
  vi.useFakeTimers({ now: Date.parse('2026-12-29T12:00:00Z') });
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  open('/portal');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function open(path: string): void {
  address = path;
  const url = new URL(path, APP);
  vi.stubGlobal('location', url);
}
const strip = (href: string) => {
  written.push(href);
  open(href);
};
const begin = async () => new URL(await startMicrosoft('https://auth.example.com/auth/v1'));

test('asks for the email only, and to come back to our own page and nowhere else', async () => {
  open('/portal?redirect_to=https://evil.example&next=//evil.example');
  const url = await begin();
  expect(url.origin + url.pathname).toBe('https://auth.example.com/auth/v1/authorize');
  const { code_challenge: challenge, ...rest } = Object.fromEntries(url.searchParams);
  expect(rest).toEqual({
    provider: 'azure',
    scopes: 'email',
    redirect_to: `${APP}/portal`,
    code_challenge_method: 's256',
    prompt: 'select_account',
  });
  const [found] = [...kept.values()].map((text) => JSON.parse(text) as { verifier: string });
  const { verifier = '' } = found ?? {};
  expect(verifier).toMatch(/^[\w-]{43}$/);
  expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
  expect(url.href).not.toContain(verifier);
});

test('has another secret each time', async () => {
  const all = [await begin(), await begin()].map((url) => url.searchParams.get('code_challenge'));
  expect(new Set(all).size).toBe(2);
});

test('takes the code out of the address at once, and uses the secret once', async () => {
  await begin();
  const { verifier } = JSON.parse([...kept.values()][0] ?? '') as { verifier: string };
  open('/portal?code=a-code#sb=');
  const arrival = takeArrival(strip);
  expect(arrival).toEqual({ code: 'a-code', verifier });
  expect([address, written]).toEqual(['/portal', ['/portal']]);
  expect(JSON.stringify([...kept])).not.toContain(verifier);
  const auth = { ask: async () => 'tokens', take: () => {} } as unknown as Auth;
  await finishMicrosoft(auth, arrival as Arrival);
  expect(kept.size).toBe(0);
  expect(takeArrival(strip)).toBeUndefined();
  // The way back button, or the same link once more.
  open('/portal?code=a-code');
  expect(takeArrival(strip)).toBeUndefined();
  expect(address).toBe('/portal');
});

test('does nothing with a code or a mistake from somebody else', () => {
  for (const path of [
    '/portal?code=of-somebody-else',
    '/portal?error=access_denied&error_description=Call+this+number',
    '/portal#error=server_error&error_description=Call+this+number',
    // What Supabase sends back to a link without a challenge.
    '/portal#access_token=a-token&expires_in=3600&provider_token=a-token&refresh_token=a-token',
  ]) {
    open(path);
    expect(takeArrival(strip)).toBeUndefined();
    expect(address).toBe('/portal');
  }
});

test('never takes tokens out of an address, also when a sign-in has begun here', async () => {
  for (const path of ['/portal#access_token=a-token&refresh_token=a-token', '/portal?code=']) {
    await begin();
    open(path);
    expect(takeArrival(strip)).toEqual({ problem: 'failed' });
    expect([address, kept.size]).toEqual(['/portal', 0]);
  }
});

test('goes on in each of two tabs that are at Microsoft at the same moment', async () => {
  const tabs = [];
  for (const code of ['first', 'second']) {
    kept = new Map();
    const challenge = (await begin()).searchParams.get('code_challenge');
    tabs.push({ code, own: kept, challenge });
  }
  for (const { code, own, challenge } of tabs) {
    kept = own;
    open(`/portal?code=${code}`);
    const arrival = takeArrival(strip) as Arrival;
    expect(arrival.code).toBe(code);
    expect(createHash('sha256').update(arrival.verifier).digest('base64url')).toBe(challenge);
  }
});

test('says that it did not work when the page is loaded again while the code is on its way', async () => {
  await begin();
  open('/portal?code=a-code');
  expect(takeArrival(strip)).toMatchObject({ code: 'a-code' });
  expect(takeArrival(strip)).toEqual({ problem: 'failed' });
  expect(takeArrival(strip)).toBeUndefined(); // once
});

test('leaves an address alone that has nothing of that', () => {
  expect(takeArrival(strip)).toBeUndefined();
  expect(written).toEqual([]);
});

test('is too late after ten minutes, and the secret has gone', async () => {
  await begin();
  vi.advanceTimersByTime(KEPT_MS - 1);
  open('/portal?code=a-code');
  expect(takeArrival(strip)).toMatchObject({ code: 'a-code' });
  kept.clear();
  await begin();
  vi.advanceTimersByTime(KEPT_MS);
  open('/portal?code=a-code');
  expect(takeArrival(strip)).toEqual({ problem: 'late' });
  expect(kept.size).toBe(0);
  // Nobody came back: the next visit takes the old one away, also without a code.
  await begin();
  vi.advanceTimersByTime(KEPT_MS);
  open('/portal');
  expect(takeArrival(strip)).toBeUndefined();
  expect(kept.size).toBe(0);
  // Or somebody has set the clock back.
  await begin();
  vi.setSystemTime(Date.now() - 1);
  open('/portal?code=a-code');
  expect(takeArrival(strip)).toEqual({ problem: 'late' });
});

test.each([
  ['error=access_denied&error_description=AADSTS65004%3A+User+declined', 'stopped'],
  [
    'error=access_denied&error_code=provider_email_needs_verification&error_description=Unverified+email',
    'not_ours',
  ],
  ['error=access_denied&error_description=AADSTS50105%3A+not+assigned+to+a+role', 'not_ours'],
  ['error=invalid_request&error_description=AADSTS50020%3A+User+account+from', 'not_ours'],
  // As Supabase Auth v2.200.0 writes them.
  [
    'error=server_error&error_code=unexpected_failure&error_description=Unable+to+exchange+external+code%3A+0.AX',
    'failed',
  ],
  [
    'error=server_error&error_code=unexpected_failure&error_description=Error+getting+user+email+from+external+provider',
    'no_email',
  ],
  [
    'error=invalid_request&error_code=bad_oauth_state&error_description=OAuth+state+has+expired',
    'late',
  ],
  ['error=invalid_request&error_code=flow_state_expired&error_description=Flow+state', 'late'],
  ['error=access_denied&error_code=user_banned&error_description=User+is+banned', 'failed'],
])('knows what "%s" means', async (query, problem) => {
  for (const path of [`/portal?${query}`, `/portal#${query}&sb=`, `/portal?${query}#${query}`]) {
    await begin();
    open(path);
    expect(takeArrival(strip)).toEqual({ problem });
    expect([address, kept.size]).toEqual(['/portal', 0]);
  }
});

test('gives the code and the secret for a sign-in, and says why that did not work', async () => {
  const asked: unknown[] = [];
  const taken: unknown[] = [];
  let answer: unknown = 'tokens';
  const auth = {
    ask: async (...args: unknown[]) => {
      asked.push(args);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    take: (tokens: unknown) => void taken.push(tokens),
  } as unknown as Auth;
  const arrival = { code: 'a-code', verifier: 'a-secret' };
  kept.set('microsoft', 'used');
  expect(await finishMicrosoft(auth, arrival)).toBeUndefined();
  expect(asked).toEqual([
    [
      'POST',
      '/token?grant_type=pkce',
      { body: { auth_code: 'a-code', code_verifier: 'a-secret' } },
    ],
  ]);
  expect(taken).toEqual(['tokens']);
  expect(kept.size).toBe(0);
  for (const [code, problem] of [
    ['flow_state_not_found', 'late'],
    ['flow_state_expired', 'late'],
    ['bad_code_verifier', 'failed'],
    ['offline', 'offline'],
    ['unknown', 'failed'],
  ] as const) {
    answer = new AuthError(400, code);
    kept.set('microsoft', 'used');
    expect([code, await finishMicrosoft(auth, arrival)]).toEqual([code, problem]);
    // Without an answer the page can be the one that is just being loaded again.
    expect([code, kept.size]).toEqual([code, problem === 'offline' ? 1 : 0]);
  }
  answer = new Error('a phone without room');
  expect(await finishMicrosoft(auth, arrival)).toBe('failed');
  expect(taken).toHaveLength(1);
});
