import { afterEach, expect, test, vi } from 'vitest';

import { ApiError, type Call } from '../src/api/call.ts';
import type { Auth } from '../src/auth/session.ts';
import { readMe } from '../src/kept.ts';
import { askWho } from '../src/person.tsx';
import { pretendBrowser } from './browser.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A phone of Sam where Kim signs in, in another tab, before the API has said who Sam is. */
function askLate(answer: () => unknown) {
  let userId = 'sam';
  const kept = pretendBrowser({ session: '{"userId":"sam"}', 'u:kim:me': 'theirs' });
  const auth = { read: () => ({ userId }) } as unknown as Auth; // askWho() uses no more of it
  const call = (async () => {
    userId = 'kim';
    kept['session'] = '{"userId":"kim"}';
    return answer();
  }) as Call;
  return { kept, asked: askWho({ auth, call }) };
}

test('what the API says about one person is never kept for the next one', async () => {
  const { kept, asked } = askLate(() => ({ handle: 'sam', sellers: [], email: 'sam@example.com' }));
  await expect(asked).resolves.toMatchObject({ state: 'account', me: { handle: 'sam' } });
  expect(kept).toEqual({ session: '{"userId":"kim"}', 'u:kim:me': 'theirs' });
});

test('that somebody is locked out says nothing about the next one', async () => {
  const { kept, asked } = askLate(() => {
    throw new ApiError('GET /v1/me', 403, { code: 'account_suspended' });
  });
  await expect(asked).resolves.toEqual({ state: 'suspended' });
  expect(kept['u:kim:me']).toBe('theirs');
});

test('for the next start the phone keeps who it was, without the email address and the phone number', async () => {
  pretendBrowser({ session: '{"userId":"sam"}' });
  const auth = { read: () => ({ userId: 'sam' }) } as unknown as Auth;
  const me = { handle: 'sam', email: 'sam@example.com', phone: '+12025550100' };
  await askWho({ auth, call: (async () => me) as Call });
  expect(readMe()).toEqual({ handle: 'sam', email: null, phone: null });
});
