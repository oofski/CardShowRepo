import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { json } from 'node:stream/consumers';

import { afterEach, describe, expect, it } from 'vitest';

import { makeTestAccounts, readTestPhones } from '../src/test-accounts.ts';

const open: { close: () => void }[] = [];
afterEach(() => {
  for (const server of open.splice(0)) server.close();
});

/** A sign-in server that knows some numbers already. */
async function authWith(known: string[], refuse?: number) {
  const asked: { request: IncomingMessage; body: Record<string, unknown> }[] = [];
  const server = createServer((request, response) => {
    json(request).then(
      (body) => answer(request, body as Record<string, unknown>, response),
      () => response.destroy(),
    );
  });
  function answer(
    request: IncomingMessage,
    body: Record<string, unknown>,
    response: ServerResponse,
  ) {
    asked.push({ request, body });
    const isKnown = known.includes(String(body['phone']));
    response.statusCode = refuse ?? (isKnown ? 422 : 200);
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(isKnown ? { error_code: 'phone_exists' } : { id: '1' }));
    known.push(String(body['phone']));
  }
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  open.push(server);
  return { asked, authUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe('test accounts', () => {
  it.each([
    ['12025550101', ['12025550101']],
    [
      '+1 (202) 555-0101, 12025550102;\n12025550103,',
      ['12025550101', '12025550102', '12025550103'],
    ],
    ['', []],
    ['2025550101', undefined],
    ['12025550101 12025550102', undefined],
    ['12025550101=123456', undefined],
  ])('reads %j', (typed, phones) => {
    expect(readTestPhones(typed)).toEqual(phones);
  });

  it('makes each account once, with both contacts confirmed', async () => {
    const { asked, authUrl } = await authWith([]);
    const options = { authUrl, secretKey: 'sb_secret_1' };
    expect(await makeTestAccounts(['12025550101', '12025550102'], options)).toEqual({ made: 2 });
    expect(await makeTestAccounts(['12025550101', '12025550102'], options)).toEqual({ made: 0 });
    expect(asked[0]?.body).toEqual({
      phone: '12025550101',
      phone_confirm: true,
      email: 'tester-12025550101@example.com',
      email_confirm: true,
    });
    expect(asked[0]?.request.url).toBe('/admin/users');
    expect(asked[0]?.request.headers).toMatchObject({ apikey: 'sb_secret_1' });
    expect(asked[0]?.request.headers.authorization).toBeUndefined();
  });

  it('says when Supabase refuses, and names no number', async () => {
    const { authUrl } = await authWith([], 401);
    const error = await makeTestAccounts(['12025550101'], {
      authUrl,
      secretKey: 'sb_secret_1',
    }).catch((caught: unknown) => caught);
    expect(String(error)).toContain('answered 401');
    expect(String(error)).not.toContain('5550101');
  });
});
