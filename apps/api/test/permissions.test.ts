import { isDeepStrictEqual } from 'node:util';

import { businessConfig } from '@app/config';
import { createSupabaseAuth } from '@app/providers';
import { fastify } from 'fastify';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { requireAccess } from '../src/access.ts';
import { createLimiter } from '../src/limits.ts';
import { renderOpenApi } from '../src/openapi.ts';
import { ROUTES } from './permission-routes.ts';
import {
  contentsOf,
  createScene,
  operationsOf,
  outcomeOf,
  prepare,
  removeAll,
  type Role,
  ROLES,
} from './permission-table.ts';
import { startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { adminsNeedSecondFactor: true });
});
afterAll(() => api.close());

it('has a row for every route of the API', () => {
  const outsideV1 = ['GET /health', 'GET /ready', 'GET /status', 'GET /robots.txt'];
  expect(operationsOf(api.app).sort()).toEqual([...Object.keys(ROUTES), ...outsideV1].sort());
});

it('names the level that a route needs in its description, and only there', async () => {
  const { paths } = JSON.parse(await renderOpenApi(api.app)) as {
    paths: Record<string, Record<string, { description?: string }>>;
  };
  const wrong = Object.entries(ROUTES).filter(([operation, { expected }]) => {
    const [method = '', path = ''] = operation.split(' ');
    const { description = '' } = paths[path]?.[method.toLowerCase()] ?? {};
    const isNeeded = expected.unverifiedOwner === '403 verification_required';
    return description.split('verificationLevel 1').length !== (isNeeded ? 2 : 1);
  });
  expect(wrong.map(([operation]) => operation)).toEqual([]);
});

it('refuses to start with a route that does not say who may use it', () => {
  const app = fastify();
  const auth = createSupabaseAuth({ url: api.auth.url, publishableKey: '' });
  requireAccess(app, {
    auth,
    loadAccount: async () => undefined,
    adminsNeedSecondFactor: false,
    limiter: createLimiter(),
    limits: businessConfig.limits,
    networkFor: () => ({ name: 'here', isOurs: false }),
    payments: api.payments.provider,
    isBusy: () => false,
  });
  expect(() => app.get('/open', async () => 'hello')).toThrow('GET /open does not say who');
});

describe.each(Object.entries(ROUTES))('%s', (operation, route) => {
  // Each test reads everything twice, so what the routes before this one left behind would make it slow.
  beforeAll(() => removeAll(api));

  it.each(Object.keys(ROLES) as Role[])('%s', async (role) => {
    const scene = await createScene(api);
    const caller = await ROLES[role](scene);
    const { method, url, body } = await prepare(scene, operation, route, caller);
    const before = await contentsOf(api);

    const response = await api.call(caller, method, url, body);

    const refused = response.statusCode >= 400;
    const changed = !isDeepStrictEqual(await contentsOf(api), before);
    expect({ outcome: outcomeOf(response), changedByRefused: refused && changed }).toEqual({
      outcome: route.expected[role],
      changedByRefused: false,
    });
  });
});
