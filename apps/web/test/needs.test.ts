import { beforeEach, expect, test, vi } from 'vitest';

import { ApiError, type Call } from '../src/api/call.ts';
import { callFor, presentNeed } from '../src/api/needs.ts';
import { API_VERSION } from '../src/api/schema.ts';
import { pretendBrowser } from './browser.ts';

const refused = (code: string) => new ApiError('GET /v1/admin/overview', 403, { code });

/** Whoever is signed in on this phone, as GET /me said last. */
function knowPerson(verificationLevel: number): void {
  pretendBrowser({
    session: '{"userId":"sam"}',
    'u:sam:me': JSON.stringify({ api: API_VERSION, answer: { verificationLevel } }),
  });
}
beforeEach(() => {
  knowPerson(0);
  return () => {
    vi.unstubAllGlobals();
  };
});

function setUp(...answers: (ApiError | string)[]) {
  const send = vi.fn<() => Promise<unknown>>(async () => {
    const answer = answers.shift();
    if (answer instanceof ApiError) throw answer;
    return answer;
  });
  const ask = () => callFor(send as Call, 'GET /v1/admin/overview', {});
  return { send, ask };
}

test.each([
  ['second_factor_required', 'code'],
  ['verification_required', 'confirm'],
])('after %s the sheet "%s" opens, and the same request goes on', async (code, need) => {
  const { send, ask } = setUp(refused(code), 'done');
  const result = ask();
  await vi.waitFor(() => expect(presentNeed()?.need).toBe(need));
  expect(send).toHaveBeenCalledOnce();
  presentNeed()?.end(true);
  await expect(result).resolves.toBe('done');
  expect(presentNeed()).toBeUndefined();
});

test('the sheet for the phone number also opens before the app knows the level of the person', async () => {
  pretendBrowser({ session: '{"userId":"sam"}' });
  const { ask } = setUp(refused('verification_required'), 'done');
  const result = ask();
  await vi.waitFor(() => expect(presentNeed()?.need).toBe('confirm'));
  presentNeed()?.end(true);
  await expect(result).resolves.toBe('done');
});

test('two requests share one sheet, and closing it is a no for both', async () => {
  const codes = Array.from({ length: 2 }, () => refused('second_factor_required'));
  const { send, ask } = setUp(...codes);
  const results = Promise.allSettled([ask(), ask()]);
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(presentNeed()).toBeDefined());
  presentNeed()?.end(false);
  const reasons = (await results).map((one) => one.status === 'rejected' && String(one.reason));
  expect(reasons).toEqual([String(codes[0]), String(codes[1])]);
  expect(send).toHaveBeenCalledTimes(2);
});

test('nothing opens for somebody who lacks something else, or after another refusal', async () => {
  knowPerson(1); // the ID and payout check is a page of its own
  await expect(setUp(refused('verification_required')).ask()).rejects.toThrow('No answer');
  await expect(setUp(refused('forbidden')).ask()).rejects.toThrow('No answer');
  expect(presentNeed()).toBeUndefined();
});
