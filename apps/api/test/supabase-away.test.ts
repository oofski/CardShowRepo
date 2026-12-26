import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';

import { startTestApi, type TestApi } from './test-api.ts';

const MINUTE = 60_000;

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterAll(async () => {
  vi.useRealTimers();
  await api.close();
});

it('lets everyone go on for an hour while nobody can sign in, and tells us ten times', async () => {
  const person = await api.addPerson();
  const claims = api.auth.claimsFor(person);
  const token = await api.auth.sign({ ...claims, exp: Number(claims.iat) + 3 * 3_600 });
  const ask = async () => {
    const headers = { authorization: `Bearer ${token}` };
    const answers = await Promise.all(
      Array.from({ length: 100 }, () => api.app.inject({ url: '/v1/me', headers })),
    );
    return [...new Set(answers.map(({ statusCode }) => statusCode))];
  };
  const askedForKeys = () => api.auth.requests['/.well-known/jwks.json'] ?? 0;
  expect(await ask()).toEqual([200]);
  const before = askedForKeys();

  api.auth.mode = 'error';
  vi.setSystemTime(Date.now() + 11 * MINUTE);
  expect(await ask()).toEqual([200]);
  expect(askedForKeys() - before).toBe(1);
  expect(api.reportError).not.toHaveBeenCalled();

  vi.setSystemTime(Date.now() + 50 * MINUTE);
  expect(await ask()).toEqual([503]);
  expect(api.reportError).toHaveBeenCalledTimes(10);

  api.auth.mode = 'ok';
  vi.setSystemTime(Date.now() + MINUTE);
  expect(await ask()).toEqual([200]);
});

it('keeps nobody waiting who only looks around while Supabase says nothing', async () => {
  const person = await api.addPerson();
  api.auth.mode = 'silent';
  vi.setSystemTime(Date.now() + 61 * MINUTE); // the keys do not count any more
  const headers = { authorization: `Bearer ${await api.auth.tokenFor(person)}` };
  const look = async () => {
    const startedAt = performance.now();
    const { statusCode } = await api.app.inject({ url: '/v1/shows', headers });
    return { statusCode, isSlow: performance.now() - startedAt > 1_000 };
  };
  expect(await look()).toEqual({ statusCode: 200, isSlow: true }); // finds out, for three seconds
  for (let n = 0; n < 3; n += 1) {
    expect(await look()).toEqual({ statusCode: 200, isSlow: false });
  }
  expect((await api.app.inject({ url: '/v1/me', headers })).statusCode).toBe(503);
  api.auth.mode = 'ok';
  vi.setSystemTime(Date.now() + 10_000);
  expect((await api.app.inject({ url: '/v1/me', headers })).statusCode).toBe(200);
});
