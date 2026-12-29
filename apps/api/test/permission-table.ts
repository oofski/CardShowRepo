import { businessConfig } from '@app/config';
import { shows } from '@app/db';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';

import type { Person, TestApi } from './test-api.ts';

const { secondFactorHours } = businessConfig.moderation;
const SELLER_PLAN = { plan: 'team' } as const; // the plan with staff logins

/** People as they exist when a request is made. A role is a relation to the seller in the scene. */
export interface Scene {
  api: TestApi;
  sellerId: string;
  owner: Person;
  staff: Person;
  bystander: Person;
  /** An open invite of the seller to somebody else. */
  inviteId: string;
  /** A private item of the seller. */
  itemId: string;
  showId: string;
  /** Runs that show and no other. */
  organizer: Person;
}

export async function createScene(api: TestApi): Promise<Scene> {
  const [owner, staff, bystander, organizer] = await Promise.all([
    api.addPerson(),
    api.addPerson(),
    api.addPerson(),
    api.addPerson(),
  ]);
  const sellerId = await api.addSeller(owner, SELLER_PLAN);
  await api.addStaff(sellerId, staff);
  const inviteId = await api.addInvite(sellerId, 'somebody@example.com');
  const itemId = await api.addItem(sellerId);
  const showId = await api.addShow({ organizerUserId: organizer.id });
  return { api, sellerId, owner, staff, bystander, inviteId, itemId, showId, organizer };
}

export type Caller = Person | ReturnType<TestApi['auth']['addUser']> | undefined;
const SUSPENDED = { status: 'suspended' } as const;
const UNVERIFIED = { phone: null, phoneConfirmed: false };

export const ROLES = {
  anonymous: async (_scene: Scene): Promise<Caller> => undefined,
  /** Signed up with Supabase Auth, but has not confirmed their age with us. */
  newcomer: async ({ api }: Scene): Promise<Caller> => api.auth.addUser(),
  unverified: ({ api }: Scene): Promise<Caller> => api.addPerson(UNVERIFIED),
  user: ({ api }: Scene): Promise<Caller> => api.addPerson(),
  /** Made the offers in the scene, and is the other side of its conversations. */
  buyer: async (scene: Scene): Promise<Caller> => scene.bystander,
  staff: async (scene: Scene): Promise<Caller> => scene.staff,
  owner: async (scene: Scene): Promise<Caller> => scene.owner,
  otherOwner: async ({ api }: Scene): Promise<Caller> => {
    const person = await api.addPerson();
    await api.addSeller(person, SELLER_PLAN);
    return person;
  },
  /** Joined the staff of the seller in the scene first, and then opened an account of their own. */
  ownerAndStaff: async (scene: Scene): Promise<Caller> => {
    const { api } = scene;
    const person = await api.addPerson();
    await api.addStaff(scene.sellerId, person);
    await api.addSeller(person, SELLER_PLAN);
    return person;
  },
  /** Had level 1 when they opened the account, and has lost it since. */
  unverifiedOwner: async ({ api }: Scene): Promise<Caller> => {
    const person = await api.addPerson(UNVERIFIED);
    await api.addSeller(person, SELLER_PLAN);
    return person;
  },
  /** Has a collection and no shop. What is behind their cards is no seller for any other route. */
  collector: async ({ api }: Scene): Promise<Caller> => {
    const person = await api.addPerson();
    const sellerId = await api.addSeller(person, { isShop: false });
    await api.addItem(sellerId, { inCollectionSince: new Date() });
    return person;
  },
  organizer: async (scene: Scene): Promise<Caller> => scene.organizer,
  otherOrganizer: async ({ api }: Scene): Promise<Caller> => {
    const person = await api.addPerson();
    await api.addShow({ organizerUserId: person.id });
    return person;
  },
  suspendedOrganizer: async (scene: Scene): Promise<Caller> => {
    const { api } = scene;
    const person = await api.addPerson({}, SUSPENDED);
    await api.db
      .update(shows)
      .set({ organizerUserId: person.id })
      .where(eq(shows.id, scene.showId));
    return person;
  },
  admin: ({ api }: Scene): Promise<Caller> =>
    api.addPerson({ hasSecondFactor: true }, { isAdmin: true }),
  /** Signed in with a password alone, where admins need more than that. */
  adminWithoutFactor: ({ api }: Scene): Promise<Caller> => api.addPerson({}, { isAdmin: true }),
  /** The code from their phone was more than 12 hours ago, and each refresh keeps that time. */
  adminWithOldCode: async ({ api }: Scene): Promise<Caller> => {
    const person = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
    const timestamp = Math.floor(Date.now() / 1_000) - (secondFactorHours * 60 + 1) * 60;
    const claims = { ...api.auth.claimsFor(person), amr: [{ method: 'totp', timestamp }] };
    return { ...person, token: await api.auth.sign(claims) };
  },
  /** Their token still looks good, but Supabase has ended the session. */
  signedOutAdmin: async ({ api }: Scene): Promise<Caller> => {
    const person = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
    api.auth.removeUser(person);
    return person;
  },
  /** The same for someone without the rights of an admin. The token counts for the rest of its hour. */
  deletedUser: async ({ api }: Scene): Promise<Caller> => {
    const person = await api.addPerson();
    api.auth.removeUser(person);
    return person;
  },
  suspendedUser: ({ api }: Scene): Promise<Caller> => api.addPerson({}, SUSPENDED),
  suspendedOwner: async ({ api }: Scene): Promise<Caller> => {
    const person = await api.addPerson({}, SUSPENDED);
    await api.addSeller(person, SELLER_PLAN);
    return person;
  },
  suspendedAdmin: ({ api }: Scene): Promise<Caller> =>
    api.addPerson({ hasSecondFactor: true }, { ...SUSPENDED, isAdmin: true }),
};
export type Role = keyof typeof ROLES;

/** A status for success, or the status and code of a refusal. */
export type Expected = Record<Role, number | string>;

export const everyone = (value: number | string): Expected =>
  Object.fromEntries(Object.keys(ROLES).map((role) => [role, value])) as Expected;

export const LOCKED_OUT = {
  anonymous: '401 sign_in_required',
  signedOutAdmin: '401 sign_in_required',
  suspendedUser: '403 account_suspended',
  suspendedOwner: '403 account_suspended',
  suspendedOrganizer: '403 account_suspended',
  suspendedAdmin: '403 account_suspended',
};
export const accounts = (status: number | string): Expected => ({
  ...everyone(status),
  ...LOCKED_OUT,
  newcomer: '403 account_required',
});
export const verified = (status: number): Expected => ({
  ...accounts(status),
  unverified: '403 verification_required',
  unverifiedOwner: '403 verification_required',
});
export const nobody: Expected = {
  ...everyone('403 forbidden'),
  ...LOCKED_OUT,
  newcomer: '403 account_required',
  signedOutAdmin: '403 forbidden', // before anybody asks Supabase
};
export const owners = (status: number): Expected => ({
  ...nobody,
  owner: status,
  otherOwner: status,
  ownerAndStaff: status,
  unverifiedOwner: '403 verification_required',
});
/** For something that belongs to the seller in the scene. Another owner must not see that it exists. */
export const thisOwner = (status: number): Expected => ({
  ...owners(status),
  otherOwner: '404 not_found',
  ownerAndStaff: '404 not_found',
});
export const admins = (status: number): Expected => ({
  ...nobody,
  admin: status,
  adminWithoutFactor: '403 second_factor_required',
  adminWithOldCode: '403 second_factor_required',
  signedOutAdmin: '401 sign_in_required',
});
/** For what a suspended person can still do: read what we have decided, and answer. */
export const evenSuspended = (status: number | string): Expected => ({
  ...accounts(status),
  suspendedUser: status,
  suspendedOwner: status,
  suspendedOrganizer: status,
  suspendedAdmin: status,
});
/** For the inventory of a seller that the caller belongs to. */
export const members = (status: number): Expected => ({
  ...owners(status),
  staff: status,
  ownerAndStaff: '400 seller_required',
});
/** For something in the inventory of the seller in the scene. */
export const theseMembers = (status: number): Expected => ({
  ...members(status),
  otherOwner: '404 not_found',
  ownerAndStaff: status, // they are staff there
});

/** The same where somebody without a shop looks after the cards of their collection. They must not see that it exists. */
export const itsOwners = (status: number): Expected => ({
  ...theseMembers(status),
  collector: '404 not_found',
});

/** For something that only those who run the show in the scene may do. */
export const theShow = (status: number): Expected => ({
  ...accounts('404 not_found'),
  organizer: status,
  admin: status,
});

export interface Route {
  expected: Expected;
  body?: Record<string, unknown> | string | ((scene: Scene) => Promise<Record<string, unknown>>);
  query?: string;
  params?: (scene: Scene, caller: Caller) => Promise<Record<string, string>>;
}

/** The request of a row, with everything that it needs. */
export async function prepare(scene: Scene, operation: string, route: Route, caller: Caller) {
  const params = (await route.params?.(scene, caller)) ?? {};
  const [method, path] = operation.split(' ') as [Parameters<TestApi['call']>[1], string];
  const url = path.replaceAll(/\{(\w+)\}/g, (_, name: string) => params[name] ?? '');
  const body = typeof route.body === 'function' ? await route.body(scene) : route.body;
  return { method, url: url + (route.query ?? ''), body };
}

/** In the words of the table. */
export function outcomeOf(response: LightMyRequestResponse): number | string {
  const { statusCode } = response;
  if (statusCode < 400) return statusCode;
  return `${statusCode} ${response.json<{ error: { code: string } }>().error.code}`;
}

/** A sum over all rows of all our tables, to see whether a refused request changed any. */
export async function contentsOf({ db }: TestApi): Promise<unknown> {
  const tables = await db.execute<{ name: string }>(
    sql`select table_name as name from information_schema.tables where table_schema = 'app' order by 1`,
  );
  const parts = tables.rows.map(
    ({ name }) =>
      `(select md5(string_agg(t::text, '|' order by t::text)) from app.${name} t) as ${name}`,
  );
  return (await db.execute(sql.raw(`select ${parts.join(', ')}`))).rows;
}

export async function removeAll({ database }: TestApi): Promise<void> {
  const tables = await database.query(
    `select string_agg(format('app.%I', table_name), ', ') as names
     from information_schema.tables where table_schema = 'app' and table_type = 'BASE TABLE'`,
  );
  await database.query(`truncate ${String(tables[0]?.['names'])}`);
}

/** Reads the tree that Fastify prints. It also has routes that are hidden from the documentation. */
export function operationsOf(app: FastifyInstance): string[] {
  const path: string[] = [];
  const tree = app.printRoutes().replace('(empty root node)', ''); // there with a route '*'
  const lines = tree.trimEnd().split('\n');
  return lines.flatMap((line) => {
    const [, indent, part, methods] = /^(.*)[├└]── (\S*)(?: \(([A-Z, ]+)\))?$/.exec(line) ?? [];
    if (indent === undefined || part === undefined) throw new Error(`Cannot read: ${line}`);
    path.splice(indent.length / 4, Infinity, part);
    const url = path.join('').replaceAll(/:(\w+)/g, '{$1}');
    const names = methods?.split(', ').filter((method) => method !== 'HEAD') ?? [];
    return names.map((method) => `${method} ${url}`);
  });
}
