import { isDeepStrictEqual } from 'node:util';

import { businessConfig } from '@app/config';
import { createSupabaseAuth } from '@app/providers';
import { fastify } from 'fastify';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { requireAccess } from '../src/access.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

const SELLER_PLAN = { plan: 'team' } as const; // the plan with staff logins

/** People as they exist when a request is made. A role is a relation to the seller in the scene. */
interface Scene {
  sellerId: string;
  owner: Person;
  staff: Person;
  bystander: Person;
  /** An open invite of the seller to somebody else. */
  inviteId: string;
}

async function createScene(): Promise<Scene> {
  const [owner, staff, bystander] = await Promise.all([
    api.addPerson(),
    api.addPerson(),
    api.addPerson(),
  ]);
  const sellerId = await api.addSeller(owner, SELLER_PLAN);
  await api.addStaff(sellerId, staff);
  const inviteId = await api.addInvite(sellerId, 'somebody@example.com');
  return { sellerId, owner, staff, bystander, inviteId };
}

type Caller = Person | ReturnType<TestApi['auth']['addUser']> | undefined;
const SUSPENDED = { status: 'suspended' } as const;

const ROLES = {
  anonymous: async (): Promise<Caller> => undefined,
  /** Signed up with Supabase Auth, but has not confirmed their age with us. */
  newcomer: async (): Promise<Caller> => api.auth.addUser(),
  unverified: (): Promise<Caller> => api.addPerson({ phone: null, phoneConfirmed: false }),
  user: (): Promise<Caller> => api.addPerson(),
  staff: async (scene: Scene): Promise<Caller> => scene.staff,
  owner: async (scene: Scene): Promise<Caller> => scene.owner,
  otherOwner: async (): Promise<Caller> => {
    const person = await api.addPerson();
    await api.addSeller(person, SELLER_PLAN);
    return person;
  },
  admin: (): Promise<Caller> => api.addPerson({}, { isAdmin: true }),
  suspendedUser: (): Promise<Caller> => api.addPerson({}, SUSPENDED),
  suspendedOwner: async (): Promise<Caller> => {
    const person = await api.addPerson({}, SUSPENDED);
    await api.addSeller(person, SELLER_PLAN);
    return person;
  },
  suspendedAdmin: (): Promise<Caller> => api.addPerson({}, { ...SUSPENDED, isAdmin: true }),
};
type Role = keyof typeof ROLES;

/** A status for success, or the status and code of a refusal. */
type Expected = Record<Role, number | string>;

const everyone = (value: number | string): Expected =>
  Object.fromEntries(Object.keys(ROLES).map((role) => [role, value])) as Expected;

const LOCKED_OUT = {
  anonymous: '401 sign_in_required',
  suspendedUser: '403 account_suspended',
  suspendedOwner: '403 account_suspended',
  suspendedAdmin: '403 account_suspended',
};
const accounts = (status: number): Expected => ({
  ...everyone(status),
  ...LOCKED_OUT,
  newcomer: '403 account_required',
});
const verified = (status: number): Expected => ({
  ...accounts(status),
  unverified: '403 verification_required',
});
const nobody: Expected = {
  ...everyone('403 forbidden'),
  ...LOCKED_OUT,
  newcomer: '403 account_required',
};
const owners = (status: number): Expected => ({ ...nobody, owner: status, otherOwner: status });
/** For something that belongs to the seller in the scene. Another owner must not see that it exists. */
const thisOwner = (status: number): Expected => ({
  ...owners(status),
  otherOwner: '404 not_found',
});
const admins = (status: number): Expected => ({ ...nobody, admin: status });

interface Route {
  expected: Expected;
  body?: Record<string, unknown>;
  params?: (scene: Scene, caller: Caller) => Promise<Record<string, string>>;
}

/** Every operation of the API. A new route fails the first test until it has a row here. */
const ROUTES: Record<string, Route> = {
  'POST /v1/me': {
    body: { handle: 'new_handle', displayName: 'New', confirmedAge: businessConfig.minimumAge },
    expected: { ...everyone('409 account_exists'), ...LOCKED_OUT, newcomer: 201 },
  },
  'GET /v1/me': { expected: accounts(200) },
  'PATCH /v1/me': { body: { displayName: 'Renamed' }, expected: accounts(200) },

  'POST /v1/seller': {
    expected: { ...verified(201), owner: '409 seller_exists', otherOwner: '409 seller_exists' },
  },
  'POST /v1/seller/onboarding': { expected: owners(200) },
  'GET /v1/seller/members': { expected: owners(200) },
  'DELETE /v1/seller/members/{userId}': {
    params: async (scene) => ({ userId: scene.staff.id }),
    expected: thisOwner(204),
  },
  'GET /v1/seller/invites': { expected: owners(200) },
  'POST /v1/seller/invites': { body: { email: 'new@example.com' }, expected: owners(201) },
  'DELETE /v1/seller/invites/{inviteId}': {
    params: async (scene) => ({ inviteId: scene.inviteId }),
    expected: thisOwner(204),
  },

  'GET /v1/invites': { expected: verified(200) },
  'POST /v1/invites/{inviteId}/accept': {
    params: async (scene, caller) => ({
      inviteId: await api.addInvite(scene.sellerId, caller?.email ?? 'nobody@example.com'),
    }),
    expected: { ...verified(200), owner: '409 already_member', staff: '409 already_member' },
  },

  'GET /v1/admin/users/{handle}': {
    params: async (scene) => ({ handle: scene.bystander.handle }),
    expected: admins(200),
  },
  'PATCH /v1/admin/users/{handle}': {
    params: async (scene) => ({ handle: scene.bystander.handle }),
    body: { status: 'suspended' },
    expected: admins(200),
  },
};

function codeOf(response: Awaited<ReturnType<TestApi['call']>>): string {
  return response.json<{ error: { code: string } }>().error.code;
}

/** All rows of all our tables, to see whether a refused request changed any. */
async function contents(): Promise<unknown> {
  const tables = await api.database.query(
    `select table_name from information_schema.tables where table_schema = 'app' order by 1`,
  );
  const names = tables.map((row) => String(row['table_name']));
  const parts = names.map(
    (name) => `(select coalesce(json_agg(t order by t.id), '[]') from app.${name} t) as ${name}`,
  );
  return api.database.query(`select ${parts.join(', ')}`);
}

it('lists every operation of the API', () => {
  const { paths } = api.app.swagger() as { paths: Record<string, Record<string, unknown>> };
  const operations = Object.entries(paths).flatMap(([path, methods]) =>
    Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`),
  );
  const outsideV1 = ['GET /health', 'GET /ready'];
  expect(operations.sort()).toEqual([...Object.keys(ROUTES), ...outsideV1].sort());
});

it('refuses to start with a route that does not say who may use it', () => {
  const app = fastify();
  const auth = createSupabaseAuth({ url: api.auth.url, publishableKey: '' });
  requireAccess(app, { auth, loadAccount: async () => undefined });
  expect(() => app.get('/open', async () => 'hello')).toThrow('GET /open does not say who');
});

describe.each(Object.entries(ROUTES))('%s', (operation, route) => {
  it.each(Object.keys(ROLES) as Role[])('%s', async (role) => {
    const scene = await createScene();
    const caller = await ROLES[role](scene);
    const params = (await route.params?.(scene, caller)) ?? {};
    const [method, path] = operation.split(' ') as ['GET' | 'POST' | 'PATCH' | 'DELETE', string];
    const url = path.replaceAll(/\{(\w+)\}/g, (_, name: string) => params[name] ?? '');
    const before = await contents();

    const response = await api.call(caller, method, url, route.body);

    const { statusCode } = response;
    const refused = statusCode >= 400;
    const outcome = refused ? `${statusCode} ${codeOf(response)}` : statusCode;
    const changed = !isDeepStrictEqual(await contents(), before);
    expect({ outcome, changedByRefused: refused && changed }).toEqual({
      outcome: route.expected[role],
      changedByRefused: false,
    });
  });
});
