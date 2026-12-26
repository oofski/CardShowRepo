import { shows } from '@app/db';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

import type { Person, TestApi } from './test-api.ts';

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
