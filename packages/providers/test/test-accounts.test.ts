import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { makeTestAccounts, readTestPhones } from '../src/test-accounts.ts';

const open: { close: () => void }[] = [];
afterEach(() => {
  for (const server of open.splice(0)) server.close();
  vi.restoreAllMocks();
});

interface User {
  id: string;
  phone: string;
  email: string;
  email_confirmed_at?: string;
}
interface Asked {
  route: string;
  body: Record<string, unknown> | undefined;
  headers: IncomingMessage['headers'];
}

/** A sign-in server with these accounts, the newest first. As the real one it has no page after the last one, only an empty one. */
async function authWith(users: User[], refuse: Record<string, number> = {}) {
  const asked: Asked[] = [];
  const server = createServer((request, response) => {
    const { method = '', url = '', headers } = request;
    text(request).then(
      (sent) => {
        const { pathname, searchParams } = new URL(url, 'http://here');
        const body = sent === '' ? undefined : (JSON.parse(sent) as Record<string, unknown>);
        asked.push({ route: `${method} ${pathname}`, body, headers });
        const [status, answer] = refuse[method]
          ? [refuse[method], { error_code: 'unexpected_failure', msg: JSON.stringify(users) }]
          : answerTo(method, pathname, searchParams, body);
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(answer));
      },
      () => response.destroy(),
    );
  });
  function answerTo(
    method: string,
    path: string,
    query: URLSearchParams,
    body: Record<string, unknown> = {},
  ): [number, unknown] {
    if (method === 'GET') {
      const [page, size] = [Number(query.get('page')), Number(query.get('per_page'))];
      return [200, { users: users.slice((page - 1) * size, page * size) }];
    }
    const { phone, email } = body as { phone: string; email: string };
    const confirmed = { ...(body['email_confirm'] === true && { email_confirmed_at: 'now' }) };
    if (method === 'PUT') {
      const found = users.find(({ id }) => path === `/admin/users/${id}`);
      if (found === undefined) return [404, { error_code: 'user_not_found' }];
      return [200, Object.assign(found, { email }, confirmed)];
    }
    if (users.some((user) => user.email === email)) return [422, { error_code: 'email_exists' }];
    if (users.some((user) => user.phone === phone)) return [422, { error_code: 'phone_exists' }];
    users.unshift({ id: randomUUID(), phone, email, ...confirmed });
    return [200, users[0]];
  }
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  open.push(server);
  const authUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { asked, options: { authUrl, secretKey: 'sb_secret_1' } };
}
const [ONE, TWO] = ['12025550101', '12025550102'];
/** Somebody who came with a number, as the sign-in server lists them. */
const withPhone = (phone: string, values: Partial<User> = {}): User => ({
  id: randomUUID(),
  phone,
  email: '',
  ...values,
});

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
    const { asked, options } = await authWith([]);
    expect(await makeTestAccounts([ONE, TWO], options)).toEqual({ made: 2, repaired: 0 });
    expect(await makeTestAccounts([ONE, TWO], options)).toEqual({ made: 0, repaired: 0 });
    expect(asked[0]?.route).toBe('POST /admin/users');
    expect(asked[0]?.body).toEqual({
      phone: ONE,
      phone_confirm: true,
      email: `tester-${ONE}@example.com`,
      email_confirm: true,
    });
    expect(asked[0]?.headers).toMatchObject({ apikey: 'sb_secret_1' });
    expect(asked[0]?.headers.authorization).toBeUndefined();
  });

  it('gives an address to whoever has signed in with a test number before', async () => {
    const [first, second] = [
      withPhone(ONE),
      withPhone(TWO, { email: 'typed-and-never-confirmed@example.com' }),
    ];
    // Others have come since then, so these two are on the last page.
    const others = Array.from({ length: 450 }, () => withPhone(''));
    const { asked, options } = await authWith([...others, first, second]);
    expect(await makeTestAccounts([ONE, TWO], options)).toEqual({ made: 0, repaired: 2 });
    expect(asked.filter(({ route }) => route.startsWith('PUT'))).toMatchObject([
      {
        route: `PUT /admin/users/${first.id}`,
        body: { email: `tester-${ONE}@example.com`, email_confirm: true },
      },
      {
        route: `PUT /admin/users/${second.id}`,
        body: { email: `tester-${TWO}@example.com`, email_confirm: true },
      },
    ]);
    expect(others.filter(({ email }) => email !== '')).toEqual([]);
    expect(await makeTestAccounts([ONE, TWO], options)).toEqual({ made: 0, repaired: 0 });
  });

  it('leaves an account alone that has a confirmed address of its own', async () => {
    const own = withPhone(ONE, { email: 'sam@example.com', email_confirmed_at: 'then' });
    const { asked, options } = await authWith([own, withPhone(TWO)]);
    expect(await makeTestAccounts([ONE, TWO], options)).toEqual({ made: 0, repaired: 1 });
    expect(own).toMatchObject({ email: 'sam@example.com', email_confirmed_at: 'then' });
    expect(asked.filter(({ route }) => route.startsWith('PUT'))).toHaveLength(1);
  });

  it.each([
    ['POST', 401],
    ['GET', 500],
    ['PUT', 422],
  ])('says when Supabase refuses a %s, and names nobody', async (method, status) => {
    const known = withPhone(ONE, { email: 'sam@example.com' });
    const { options } = await authWith([known], { [method]: status });
    const error = await makeTestAccounts([ONE], options).catch((caught: unknown) => caught);
    expect(String(error)).toContain(`answered ${status}`);
    expect(String(error)).not.toMatch(/555|@/);
  });

  it('does not say that all is well when nobody finds the account', async () => {
    // Not as it was asked, so the number is there and nobody has it.
    const { options } = await authWith([withPhone(ONE)]);
    const users = { users: [] };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) =>
      init?.method === 'POST'
        ? Response.json({ error_code: 'phone_exists' }, { status: 422 })
        : Response.json(users),
    );
    const error = await makeTestAccounts([ONE], options).catch((caught: unknown) => caught);
    expect(String(error)).toContain('did not find');
    expect(String(error)).not.toMatch(/555|@/);
  });
});
