import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { startTestApi, type TestApi } from './test-api.ts';

const ADDRESS = '203.0.113.7';
const logs: string[] = [];
let api: TestApi;
beforeAll(async () => {
  const few = [{ max: 4, seconds: 86_400 }];
  const limits = { ...businessConfig.limits, person: few, address: few };
  api = await startTestApi(inject('databaseServerUrl'), { limits, logs });
});
afterAll(() => api.close());

it('names who asks too much when they are signed in, and nobody else', async () => {
  const [eager, other] = [await api.addPerson(), await api.addPerson()];
  const token = await api.auth.tokenFor(eager);
  const path = `/v1/threads/${randomUUID()}/messages`;
  const ask = async (authorization?: string) => {
    const response = await api.app.inject({
      method: 'POST',
      url: path,
      payload: { body: 'I live at 1 Main St', clientId: randomUUID() },
      remoteAddress: ADDRESS,
      headers: authorization === undefined ? {} : { authorization },
    });
    return response.statusCode;
  };
  const sixTimes = async (authorization?: string) => {
    const codes: number[] = [];
    for (let n = 0; n < 6; n += 1) codes.push(await ask(authorization));
    return codes;
  };
  expect(await sixTimes(`Bearer ${token}`)).toEqual([404, 404, 404, 404, 429, 429]);
  expect(await sixTimes(`Bearer ${token}x`)).toEqual([401, 401, 401, 401, 429, 429]);
  expect(await sixTimes()).toEqual([429, 429, 429, 429, 429, 429]);
  expect(await ask(`Bearer ${await api.auth.tokenFor(other)}`)).toBe(404);

  const lines = logs.map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(lines).toHaveLength(19);
  const line = {
    level: 30,
    time: expect.any(String) as string,
    service: 'api',
    requestId: expect.any(String) as string,
    req: { method: 'POST', route: '/v1/threads/:threadId/messages' },
    res: { statusCode: 429 },
    code: 'too_many_requests',
    responseTimeMs: expect.any(Number) as number,
    msg: 'request completed',
  };
  const refused = lines.filter(({ code }) => code === 'too_many_requests');
  const named = { ...line, userId: eager.id };
  // Nothing else of them, and nothing at all of a stranger, who only counts by their address.
  expect(refused).toEqual([named, named, ...Array.from({ length: 8 }, () => line)]);
  const rest = lines.filter((one) => !refused.includes(one));
  for (const secret of [eager.id, other.id]) expect(JSON.stringify(rest)).not.toContain(secret);
  for (const secret of [ADDRESS, 'Main St', eager.handle, eager.email, eager.phone, token]) {
    expect(logs.join('')).not.toContain(secret);
  }
});
