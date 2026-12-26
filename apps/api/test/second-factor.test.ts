import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
let admin: Person;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { adminsNeedSecondFactor: true });
  admin = await api.addPerson({}, { isAdmin: true });
});
afterAll(() => api.close());

/** A token whose claim says something else about the sign-in. undefined = it says nothing. */
async function request(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, aal: unknown) {
  const token = await api.auth.sign({ ...api.auth.claimsFor(admin), aal });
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

it('shows on the account, so that the app can ask for the code', async () => {
  const me = async (person: Person) => (await api.call(person, 'GET', '/v1/me')).json<object>();
  expect(await me(admin)).toMatchObject({ isAdmin: true, hasSecondFactor: false });
  admin.hasSecondFactor = true;
  expect(await me(admin)).toMatchObject({ isAdmin: true, hasSecondFactor: true });
  const renamed = await api.call(admin, 'PATCH', '/v1/me', { displayName: 'Admin' });
  expect(renamed.json()).toMatchObject({ isAdmin: true, hasSecondFactor: true });
  // It makes nobody an admin.
  const person = await api.addPerson({ hasSecondFactor: true });
  expect(await me(person)).toMatchObject({ isAdmin: false, hasSecondFactor: true });
  expect((await api.call(person, 'GET', '/v1/admin/overview')).json()).toMatchObject({
    error: { code: 'forbidden' },
  });
});
