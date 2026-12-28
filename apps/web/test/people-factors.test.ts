import { beforeEach, expect, test } from 'vitest';

import { countFactors, enterCode, finishFactor, startFactor } from '../src/auth/factors.ts';
import { type Auth, AuthError } from '../src/auth/session.ts';

/** The sign-in server, as far as this is about codes. By their id, and the code that each phone shows. */
let factors: Record<string, { status: 'verified' | 'unverified'; code: string }> = {};
let asked: string[] = [];
let taken: unknown[] = [];
beforeEach(() => {
  factors = {};
  asked = [];
  taken = [];
});
const auth = {
  token: async () => 'token',
  take: (answer: unknown) => void taken.push(answer),
  ask: async (method: string, path: string, { body }: { body?: object } = {}) => {
    asked.push(`${method} ${path}`);
    const [, , id = '', step] = path.split('/');
    if (path === '/user') {
      return { factors: Object.entries(factors).map(([one, { status }]) => ({ id: one, status })) };
    }
    if (method === 'DELETE') {
      delete factors[id];
      return undefined;
    }
    if (path === '/factors') {
      factors['new'] = { status: 'unverified', code: '111111' };
      return { id: 'new', totp: { uri: 'otpauth://x', secret: 'S', qr_code: 'a picture' } };
    }
    if (step === 'challenge') return { id: `challenge of ${id}` };
    if (Reflect.get(body ?? {}, 'code') !== factors[id]?.code) {
      throw new AuthError(422, 'mfa_verification_failed');
    }
    return `signed in with ${id}`;
  },
} as unknown as Auth; // factors.ts uses no more of it

test('an unfinished one is deleted before a new one is made, and a finished one stays', async () => {
  factors = {
    old: { status: 'unverified', code: '1' },
    good: { status: 'verified', code: '2' },
  };
  const made = await startFactor(auth, 'Dealt Cards');
  expect(asked).toEqual(['GET /user', 'DELETE /factors/old', 'POST /factors']);
  expect(made).toEqual({ id: 'new', uri: 'otpauth://x', secret: 'S' });
  await expect(countFactors(auth)).resolves.toBe(1);

  await expect(finishFactor(auth, 'new', '000000')).rejects.toThrow('mfa_verification_failed');
  expect(taken).toEqual([]);
  await finishFactor(auth, 'new', '111111');
  expect(taken).toEqual(['signed in with new']);
});

test('the code of each phone is good, a wrong one is not, and without a phone it says so', async () => {
  factors = {
    first: { status: 'verified', code: '222222' },
    unfinished: { status: 'unverified', code: '333333' },
    second: { status: 'verified', code: '444444' },
  };
  await enterCode(auth, '222222');
  await enterCode(auth, '444444');
  expect(taken).toEqual(['signed in with first', 'signed in with second']);
  for (const wrong of ['000000', '333333']) {
    await expect(enterCode(auth, wrong)).rejects.toThrow('mfa_verification_failed');
  }
  factors = {};
  await expect(enterCode(auth, '222222')).rejects.toThrow('mfa_factor_not_found');
  expect(taken).toHaveLength(2);
});
