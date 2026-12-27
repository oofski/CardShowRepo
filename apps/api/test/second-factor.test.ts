import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
let admin: Person;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { adminsNeedSecondFactor: true });
  admin = await api.addPerson({}, { isAdmin: true });
});
afterAll(() => api.close());

/**
 * A token whose claims say something else about the sign-in. undefined = they say nothing. In each a code was typed
 * a moment ago, unless amr says something else.
 */
async function request(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  aal: unknown,
  amr: unknown = [{ method: 'totp', timestamp: Math.floor(Date.now() / 1_000) }],
) {
  const token = await api.auth.sign({ ...api.auth.claimsFor(admin), aal, amr });
  const response = await api.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(method !== 'GET' && { payload: {} }),
  });
  const body = response.json<{ error?: { code: string } }>();
  return [response.statusCode, body.error?.code];
}
const WITHOUT = ['aal1', undefined, 'aal3', 'AAL2', 2];

it('is asked for on every route for admins, whatever else the token says', async () => {
  const { paths } = JSON.parse(JSON.stringify(api.app.swagger())) as {
    paths: Record<string, Record<string, unknown>>;
  };
  const routes = Object.entries(paths)
    .filter(([path]) => path.startsWith('/v1/admin/'))
    .flatMap(([path, methods]) => Object.keys(methods).map((method) => [method, path] as const));
  expect(routes.length).toBeGreaterThan(20);
  const id = '00000000-0000-4000-8000-000000000000';
  for (const [name, path] of routes) {
    const method = name.toUpperCase() as 'GET' | 'POST' | 'PATCH' | 'DELETE';
    const url = path.replace('{handle}', 'nobody_here').replaceAll(/\{\w+\}/g, id);
    for (const aal of WITHOUT) {
      expect([method, url, aal, ...(await request(method, url, aal))]).toEqual([
        method,
        url,
        aal,
        403,
        'second_factor_required',
      ]);
    }
    expect((await request(method, url, 'aal2'))[1]).not.toBe('second_factor_required');
  }
});

it('is also needed for the rights that admins have on other routes', async () => {
  const showId = await api.addShow();
  for (const aal of WITHOUT) {
    expect(await request('GET', `/v1/shows/${showId}/roster`, aal)).toEqual([404, 'not_found']);
    expect(await request('POST', '/v1/shows', aal)).toEqual([403, 'second_factor_required']);
  }
  expect((await request('GET', `/v1/shows/${showId}/roster`, 'aal2'))[0]).toBe(200);
});

it('is only there when the token says when the code was typed', async () => {
  const now = Math.floor(Date.now() / 1_000);
  const without = [
    [],
    null,
    'totp',
    ['totp'],
    [{ method: 'totp' }],
    [{ method: 'totp', timestamp: String(now) }],
    [{ method: 'password', timestamp: now }],
  ];
  for (const amr of without) {
    const answer = await request('GET', '/v1/admin/overview', 'aal2', amr);
    expect([amr, ...answer]).toEqual([amr, 403, 'second_factor_required']);
  }
});

it('is asked for again after 12 hours, however often the session was refreshed', async () => {
  const [tired, showId] = [await api.addPerson({}, { isAdmin: true }), await api.addShow()];
  const ask = async (minutes: number, url: string) => {
    const timestamp = Math.floor(Date.now() / 1_000) - minutes * 60;
    const signIn = { aal: 'aal2', amr: [{ method: 'totp', timestamp }] };
    const token = await api.auth.sign({ ...api.auth.claimsFor(tired), ...signIn });
    const headers = { authorization: `Bearer ${token}` };
    return (await api.app.inject({ url, headers })).statusCode;
  };
  const twelveHours = 12 * 60;
  for (const url of ['/v1/admin/overview', `/v1/shows/${showId}/roster`]) {
    expect(await ask(twelveHours - 1, url)).toBe(200);
    expect(await ask(twelveHours + 1, url)).toBe(url.includes('admin') ? 403 : 404);
  }
  expect(await ask(twelveHours + 1, '/v1/me')).toBe(200); // like everyone else
  // Whoever writes the app must not think that the token says enough.
  const { info, components } = JSON.parse(JSON.stringify(api.app.swagger())) as {
    info: { description: string };
    components: { schemas: { Me: { properties: Record<string, { description?: string }> } } };
  };
  const refusal = info.description
    .split('\n')
    .find((line) => line.includes('second_factor_required'));
  for (const text of [refusal, components.schemas.Me.properties['hasSecondFactor']?.description]) {
    expect(text).toContain('in the last 12 hours');
  }
});

describe('the session of an admin', () => {
  it('ends when they sign out, on every route, and not an hour later', async () => {
    const [gone, showId] = [
      await api.addPerson({ hasSecondFactor: true }, { isAdmin: true }),
      await api.addShow(),
    ];
    const urls = ['/v1/admin/overview', `/v1/shows/${showId}/roster`, '/v1/me'];
    const ask = () =>
      Promise.all(urls.map(async (url) => (await api.call(gone, 'GET', url)).statusCode));
    expect(await ask()).toEqual([200, 200, 200]);
    api.auth.removeUser(gone);
    expect(await ask()).toEqual([401, 401, 401]);
    // What everybody may see stays open.
    expect((await api.call(gone, 'GET', `/v1/shows/${showId}`)).statusCode).toBe(200);
  });

  it('cannot be checked while Supabase is away, and nobody else has to wait for that', async () => {
    const person = await api.addPerson();
    const strong = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
    expect((await api.call(strong, 'GET', '/v1/shows')).statusCode).toBe(200); // the keys are known
    const asked = api.auth.requests['/user'] ?? 0;
    expect((await api.call(person, 'GET', '/v1/notifications/count')).statusCode).toBe(200);
    expect(api.auth.requests['/user'] ?? 0).toBe(asked);
    api.auth.mode = 'error';
    const refused = await api.call(strong, 'GET', '/v1/admin/overview');
    expect([refused.statusCode, refused.headers['retry-after']]).toEqual([503, '5']);
    expect((await api.call(person, 'GET', '/v1/notifications/count')).statusCode).toBe(200);
    api.auth.mode = 'ok';
    expect((await api.call(strong, 'GET', '/v1/admin/overview')).statusCode).toBe(200);
  });
});

it('tells us when Supabase does not know our key, and does not send an admin to the sign-in', async () => {
  const strong = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
  api.reportError.mockClear();
  api.auth.mode = 'wrong key';
  const answer = await api.call(strong, 'GET', '/v1/admin/overview');
  api.auth.mode = 'ok';
  expect(answer.statusCode).toBe(503);
  expect(api.reportError).toHaveBeenCalledOnce();
});

it('shows on the account, so that the app can ask for the code', async () => {
  const me = async (person: Person) => (await api.call(person, 'GET', '/v1/me')).json<object>();
  expect(await me(admin)).toMatchObject({ isAdmin: true, hasSecondFactor: false });
  admin.hasSecondFactor = true;
  expect(await me(admin)).toMatchObject({ isAdmin: true, hasSecondFactor: true });
  const renamed = await api.call(admin, 'PATCH', '/v1/me', { displayName: 'Renamed' });
  expect(renamed.json()).toMatchObject({ isAdmin: true, hasSecondFactor: true });
  // It makes nobody an admin.
  const person = await api.addPerson({ hasSecondFactor: true });
  expect(await me(person)).toMatchObject({ isAdmin: false, hasSecondFactor: true });
  expect((await api.call(person, 'GET', '/v1/admin/overview')).json()).toMatchObject({
    error: { code: 'forbidden' },
  });
});
