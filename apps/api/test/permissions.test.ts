import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { businessConfig } from '@app/config';
import { blocks, expenses, items, messages, sales, shows, threads, users } from '@app/db';
import { createSupabaseAuth } from '@app/providers';
import { eq, sql } from 'drizzle-orm';
import { fastify } from 'fastify';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { requireAccess } from '../src/access.ts';
import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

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
  /** A private item of the seller. */
  itemId: string;
  showId: string;
  /** Runs that show and no other. */
  organizer: Person;
}

async function createScene(): Promise<Scene> {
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
  return { sellerId, owner, staff, bystander, inviteId, itemId, showId, organizer };
}

type Caller = Person | ReturnType<TestApi['auth']['addUser']> | undefined;
const SUSPENDED = { status: 'suspended' } as const;
const UNVERIFIED = { phone: null, phoneConfirmed: false };

const ROLES = {
  anonymous: async (): Promise<Caller> => undefined,
  /** Signed up with Supabase Auth, but has not confirmed their age with us. */
  newcomer: async (): Promise<Caller> => api.auth.addUser(),
  unverified: (): Promise<Caller> => api.addPerson(UNVERIFIED),
  user: (): Promise<Caller> => api.addPerson(),
  /** Made the offers in the scene, and is the other side of its conversations. */
  buyer: async (scene: Scene): Promise<Caller> => scene.bystander,
  staff: async (scene: Scene): Promise<Caller> => scene.staff,
  owner: async (scene: Scene): Promise<Caller> => scene.owner,
  otherOwner: async (): Promise<Caller> => {
    const person = await api.addPerson();
    await api.addSeller(person, SELLER_PLAN);
    return person;
  },
  /** Joined the staff of the seller in the scene first, and then opened an account of their own. */
  ownerAndStaff: async (scene: Scene): Promise<Caller> => {
    const person = await api.addPerson();
    await api.addStaff(scene.sellerId, person);
    await api.addSeller(person, SELLER_PLAN);
    return person;
  },
  /** Had level 1 when they opened the account, and has lost it since. */
  unverifiedOwner: async (): Promise<Caller> => {
    const person = await api.addPerson(UNVERIFIED);
    await api.addSeller(person, SELLER_PLAN);
    return person;
  },
  organizer: async (scene: Scene): Promise<Caller> => scene.organizer,
  otherOrganizer: async (): Promise<Caller> => {
    const person = await api.addPerson();
    await api.addShow({ organizerUserId: person.id });
    return person;
  },
  suspendedOrganizer: async (scene: Scene): Promise<Caller> => {
    const person = await api.addPerson({}, SUSPENDED);
    await api.db
      .update(shows)
      .set({ organizerUserId: person.id })
      .where(eq(shows.id, scene.showId));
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
  suspendedOrganizer: '403 account_suspended',
  suspendedAdmin: '403 account_suspended',
};
const accounts = (status: number | string): Expected => ({
  ...everyone(status),
  ...LOCKED_OUT,
  newcomer: '403 account_required',
});
const verified = (status: number): Expected => ({
  ...accounts(status),
  unverified: '403 verification_required',
  unverifiedOwner: '403 verification_required',
});
const nobody: Expected = {
  ...everyone('403 forbidden'),
  ...LOCKED_OUT,
  newcomer: '403 account_required',
};
const owners = (status: number): Expected => ({
  ...nobody,
  owner: status,
  otherOwner: status,
  ownerAndStaff: status,
  unverifiedOwner: '403 verification_required',
});
/** For something that belongs to the seller in the scene. Another owner must not see that it exists. */
const thisOwner = (status: number): Expected => ({
  ...owners(status),
  otherOwner: '404 not_found',
  ownerAndStaff: '404 not_found',
});
const admins = (status: number): Expected => ({ ...nobody, admin: status });
/** For the inventory of a seller that the caller belongs to. */
const members = (status: number): Expected => ({
  ...owners(status),
  staff: status,
  ownerAndStaff: '400 seller_required',
});
/** For something in the inventory of the seller in the scene. */
const theseMembers = (status: number): Expected => ({
  ...members(status),
  otherOwner: '404 not_found',
  ownerAndStaff: status, // they are staff there
});

/** For something that only those who run the show in the scene may do. */
const theShow = (status: number): Expected => ({
  ...accounts('404 not_found'),
  organizer: status,
  admin: status,
});

interface Route {
  expected: Expected;
  body?: Record<string, unknown> | string | ((scene: Scene) => Promise<Record<string, unknown>>);
  query?: string;
  params?: (scene: Scene, caller: Caller) => Promise<Record<string, string>>;
}

/** The show of the scene is on one of these. */
const NEXT_DATES = Array.from({ length: 10 }, (_, day) =>
  new Date(Date.now() + day * DAY).toISOString().slice(0, 10),
);
const CSV = 'Sport,Brand,Year,Set,Player\nGolf,Upper Deck,2001,Golf,Tiger Woods';
async function makeSlab(itemId: string): Promise<void> {
  const slab = { grader: 'PSA', certNumber: '84512277', grade: '9' } as const;
  await api.db.update(items).set(slab).where(eq(items.id, itemId));
}
const item = async (scene: Scene) => ({ itemId: scene.itemId });
const show = async (scene: Scene) => ({ showId: scene.showId });
const booth = async ({ showId, sellerId }: Scene) => ({
  showId,
  boothId: await api.addBooth(showId, sellerId, { tableNumber: '214' }),
});

/** An item of the seller in the scene that is live, at a show that is on. */
async function addItemAtShow({ sellerId }: Scene): Promise<string> {
  const [startsAt, endsAt] = [new Date(Date.now() - DAY / 24), new Date(Date.now() + DAY / 24)];
  await api.addBooth(await api.addShow({ startsAt, endsAt }), sellerId);
  return api.addItem(sellerId, { visibility: 'live' });
}
const offerOfBuyer = async (scene: Scene) => ({
  offerId: await api.addOffer(await addItemAtShow(scene), { buyerId: scene.bystander.id }),
});
/** For the two sides of an offer. Someone else must not see that it exists. */
const thisDeal = (seller: number | string, buyer: number | string): Expected => ({
  ...accounts('404 not_found'),
  owner: seller,
  staff: seller,
  ownerAndStaff: seller,
  buyer,
});
const NEEDS_LEVEL_1 = {
  unverified: '403 verification_required',
  unverifiedOwner: '403 verification_required',
};
const OFFER_ROUTES: Record<string, Route> = {
  'POST /v1/items/{itemId}/offers': {
    params: async (scene) => ({ itemId: await addItemAtShow(scene) }),
    body: { channel: 'booth', amountCents: 1_000 },
    expected: {
      ...verified(201),
      owner: '409 own_item',
      staff: '409 own_item',
      ownerAndStaff: '409 own_item',
    },
  },
  'GET /v1/offers/{offerId}': { params: offerOfBuyer, expected: thisDeal(200, 200) },
  'POST /v1/offers/{offerId}/accept': {
    params: offerOfBuyer,
    expected: { ...thisDeal(200, '409 not_your_turn'), ...NEEDS_LEVEL_1 },
  },
  'POST /v1/offers/{offerId}/counter': {
    params: offerOfBuyer,
    body: { amountCents: 2_000 },
    expected: { ...thisDeal(201, '409 not_your_turn'), ...NEEDS_LEVEL_1 },
  },
  'POST /v1/offers/{offerId}/decline': {
    params: offerOfBuyer,
    expected: thisDeal(200, '409 not_your_turn'),
  },
  'POST /v1/offers/{offerId}/withdraw': {
    params: offerOfBuyer,
    expected: thisDeal('409 not_your_turn', 200),
  },
  'POST /v1/reservations/{reservationId}/cancel': {
    params: async (scene) => {
      const itemId = await addItemAtShow(scene);
      const buyerId = scene.bystander.id;
      return { reservationId: await api.holdItem(itemId, { buyerId }) };
    },
    expected: thisDeal(200, 200),
  },
  'GET /v1/deals': { query: '?tab=pending', expected: accounts(200) },
};

// Sales, profit and expenses.
const A_CLIENT_ID = '5b0c6a5e-6f0e-4a52-9d6c-0d5c1f1f7a11';
async function addSale({ sellerId, itemId }: Scene): Promise<Record<string, string>> {
  const saleId = randomUUID();
  await api.db
    .insert(sales)
    .values({ id: saleId, itemId, sellerId, priceCents: 500, soldAt: new Date() });
  await api.db.update(items).set({ saleState: 'completed' }).where(eq(items.id, itemId));
  return { saleId };
}
async function addExpense({ sellerId }: Scene): Promise<Record<string, string>> {
  const expenseId = randomUUID();
  const expense = { id: expenseId, sellerId, spentOn: '2026-03-07', amountCents: 500 };
  await api.db.insert(expenses).values({ ...expense, note: 'Table' });
  return { expenseId };
}
const SALE_ROUTES: Record<string, Route> = {
  'POST /v1/items/{itemId}/mark-sold': {
    params: item,
    body: { clientId: A_CLIENT_ID, priceCents: 500, showId: null },
    expected: theseMembers(201),
  },
  'POST /v1/sales/{saleId}/undo': { params: addSale, expected: theseMembers(200) },
  'GET /v1/sales': { query: '?as=buyer', expected: verified(200) },
  'GET /v1/seller/pnl': { expected: owners(200) },
  'GET /v1/seller/pnl/shows': { expected: owners(200) },
  'GET /v1/seller/pnl/items': { expected: owners(200) },
  'GET /v1/seller/expenses': { expected: owners(200) },
  'POST /v1/seller/expenses': {
    body: { showId: null, spentOn: '2026-03-07', amountCents: 500, note: 'Table' },
    expected: owners(201),
  },
  'DELETE /v1/seller/expenses/{expenseId}': { params: addExpense, expected: thisOwner(204) },
};

/** A conversation of the bystander with the seller, who has the last word. */
async function addThread({ itemId, sellerId, bystander, owner }: Scene) {
  const threadId = randomUUID();
  const both = { itemId, sellerId, buyerId: bystander.id, about: 'A card' };
  await api.db
    .insert(threads)
    .values({ id: threadId, ...both, messageCount: 1, lastMessageAt: new Date() });
  await api.db.insert(messages).values({ threadId, senderId: owner.id, number: 1, body: 'Hello' });
  return { threadId };
}
/** For the two sides of that conversation. Nobody else must see that it exists, also no admin. */
const bothSides = (status: number): Expected => ({
  ...accounts('404 not_found'),
  buyer: status,
  staff: status,
  owner: status,
  ownerAndStaff: status, // they are staff there
});
const publicItem = async ({ sellerId }: Scene) => ({
  itemId: await api.addItem(sellerId, { visibility: 'live' }),
});
const ofThisSeller = (answer: string) => ({ staff: answer, owner: answer, ownerAndStaff: answer });

const MESSAGE_ROUTES: Record<string, Route> = {
  'POST /v1/threads': {
    body: async (scene) => ({ ...(await publicItem(scene)), body: 'Is it still there?' }),
    expected: { ...verified(201), ...ofThisSeller('409 own_item') },
  },
  'GET /v1/threads': { query: '?side=buying', expected: accounts(200) },
  'GET /v1/threads/{threadId}/messages': { params: addThread, expected: bothSides(200) },
  'POST /v1/threads/{threadId}/messages': {
    params: addThread,
    body: { body: 'Yes' },
    expected: {
      ...bothSides(201),
      unverified: '403 verification_required',
      unverifiedOwner: '403 verification_required',
    },
  },
  'POST /v1/blocks': { body: addThread, expected: bothSides(201) },
  'GET /v1/blocks': { expected: accounts(200) },
  'DELETE /v1/blocks/{blockId}': {
    params: async ({ owner, bystander }) => {
      const blockId = randomUUID();
      const people = { blockerId: owner.id, blockedId: bystander.id };
      await api.db.insert(blocks).values({ id: blockId, ...people });
      return { blockId };
    },
    expected: { ...accounts('404 not_found'), owner: 204 }, // staff cannot take back what they did
  },
  'POST /v1/reports': {
    body: async (scene) => ({ ...(await publicItem(scene)), reason: 'fake' }),
    expected: { ...accounts(201), ...ofThisSeller('409 own_content') },
  },
};

/** Every route of the API. A new one fails the first test until it has a row here. */
const ROUTES: Record<string, Route> = {
  ...OFFER_ROUTES,
  ...SALE_ROUTES,
  ...MESSAGE_ROUTES,
  'POST /v1/me': {
    body: { handle: 'new_handle', displayName: 'New', confirmedAge: businessConfig.minimumAge },
    expected: { ...everyone('409 account_exists'), ...LOCKED_OUT, newcomer: 201 },
  },
  'GET /v1/me': { expected: accounts(200) },
  'PATCH /v1/me': { body: { displayName: 'Renamed' }, expected: accounts(200) },

  'POST /v1/seller': {
    expected: {
      ...verified(201),
      owner: '409 seller_exists',
      otherOwner: '409 seller_exists',
      ownerAndStaff: '409 seller_exists',
    },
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
    expected: {
      ...verified(200),
      owner: '409 already_member',
      staff: '409 already_member',
      ownerAndStaff: '409 already_member',
    },
  },

  'GET /v1/cards': { expected: everyone(200) },
  'GET /v1/cards/{cardId}': {
    params: async () => ({ cardId: await api.addCard() }),
    expected: everyone(200),
  },

  'GET /v1/listings': { expected: everyone(200) },
  'GET /v1/listings/{itemId}': {
    params: async (scene) => ({
      itemId: await api.addItem(scene.sellerId, { visibility: 'live' }),
    }),
    expected: everyone(200),
  },

  'GET /v1/items': { expected: members(200) },
  'POST /v1/items': {
    body: {
      card: { sport: 'baseball', brand: 'Topps', year: '2024', setName: 'Topps', player: 'New' },
    },
    expected: members(201),
  },
  'GET /v1/items/{itemId}': { params: item, expected: theseMembers(200) },
  'PATCH /v1/items/{itemId}': {
    params: item,
    body: { version: 1, visibility: 'next_show' },
    expected: theseMembers(200),
  },
  'DELETE /v1/items/{itemId}': { params: item, expected: theseMembers(204) },
  'POST /v1/items/bulk': {
    body: { itemIds: ['00000000-0000-4000-8000-000000000000'], visibility: 'private' },
    expected: members(200),
  },

  'POST /v1/items/{itemId}/photos': {
    params: item,
    body: { kind: 'front', contentType: 'image/webp', bytes: 1_000 },
    expected: theseMembers(201),
  },
  'POST /v1/items/{itemId}/photos/{photoId}/uploaded': {
    params: async (scene) => ({
      itemId: scene.itemId,
      photoId: await api.addPhoto(scene.itemId, { status: 'waiting', rendering: 0 }),
    }),
    body: {},
    expected: theseMembers(200),
  },
  'PATCH /v1/items/{itemId}/photos/{photoId}': {
    params: async (scene) => {
      await makeSlab(scene.itemId);
      const photoId = await api.addPhoto(scene.itemId, { originalType: 'image/jpeg' });
      return { itemId: scene.itemId, photoId };
    },
    body: { corners: null },
    expected: theseMembers(200),
  },
  'POST /v1/items/{itemId}/photos/{photoId}/confirm': {
    params: async (scene) => {
      await makeSlab(scene.itemId);
      const checks = {
        cornerState: 'found',
        foundCorners: null,
        warnings: [],
        measured: null,
      } as const;
      const photoId = await api.addPhoto(scene.itemId, {
        checks: { ...checks, warnings: [], numbers: [] },
      });
      return { itemId: scene.itemId, photoId };
    },
    body: { certNumber: '84512277' },
    expected: theseMembers(200),
  },
  'DELETE /v1/items/{itemId}/photos/{photoId}': {
    params: async (scene) => ({
      itemId: scene.itemId,
      photoId: await api.addPhoto(scene.itemId),
    }),
    expected: theseMembers(204),
  },

  'POST /v1/scan/cert': {
    body: { code: 'https://www.psacard.com/cert/84512277' },
    expected: members(200),
  },
  'POST /v1/scan/upc': {
    body: { code: '887521124350' },
    expected: members(200),
  },

  'POST /v1/items/import': { body: CSV, expected: members(200) },
  'POST /v1/admin/cards/import': { body: CSV, query: '?source=List', expected: admins(200) },

  'GET /v1/shows': { expected: everyone(200) },
  'GET /v1/shows/{showId}': { params: show, expected: everyone(200) },
  'GET /v1/shows/{showId}/booths': { params: show, expected: everyone(200) },
  'GET /v1/booths/{boothId}': { params: booth, expected: everyone(200) },

  'GET /v1/seller/booths': { expected: members(200) },
  'POST /v1/shows/{showId}/booths': {
    params: show,
    body: { tableNumber: '214', dates: NEXT_DATES },
    expected: members(201),
  },
  'PATCH /v1/booths/{boothId}': {
    params: booth,
    body: { tableNumber: '215' },
    expected: theseMembers(200),
  },
  'POST /v1/booths/{boothId}/accept': {
    params: async ({ showId, sellerId }) => ({
      boothId: await api.addBooth(showId, sellerId, { status: 'invited' }),
    }),
    body: { dates: NEXT_DATES },
    expected: theseMembers(200),
  },
  'DELETE /v1/booths/{boothId}': { params: booth, expected: theseMembers(204) },

  'POST /v1/shows': {
    body: {
      name: 'New Show',
      venue: 'Hall',
      city: 'Dallas',
      region: 'TX',
      timeZone: 'America/Chicago',
      days: [{ date: '2099-01-10', opens: '09:00', closes: '17:00' }],
    },
    expected: admins(201),
  },
  'PATCH /v1/shows/{showId}': {
    params: show,
    body: { version: 1, name: 'New name' },
    expected: theShow(200),
  },
  'GET /v1/shows/{showId}/roster': { params: show, expected: theShow(200) },
  'POST /v1/shows/{showId}/invitations': {
    params: async (scene) => {
      await api.addSeller(scene.bystander);
      // The body is the same for everyone, so the invited seller has a handle that is known before.
      await api.db
        .update(users)
        .set({ handle: `old_${scene.bystander.handle.slice(-12)}` })
        .where(eq(users.handle, 'invited_seller'));
      await api.db
        .update(users)
        .set({ handle: 'invited_seller' })
        .where(eq(users.id, scene.bystander.id));
      return { showId: scene.showId };
    },
    body: { sellerHandle: 'invited_seller' },
    expected: theShow(201),
  },
  'PATCH /v1/shows/{showId}/booths/{boothId}': {
    params: booth,
    body: { decision: 'confirm' },
    expected: theShow(200),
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

/** A sum over all rows of all our tables, to see whether a refused request changed any. */
async function contents(): Promise<unknown> {
  const tables = await api.db.execute<{ name: string }>(
    sql`select table_name as name from information_schema.tables where table_schema = 'app' order by 1`,
  );
  const parts = tables.rows.map(
    ({ name }) =>
      `(select md5(string_agg(t::text, '|' order by t::text)) from app.${name} t) as ${name}`,
  );
  return (await api.db.execute(sql.raw(`select ${parts.join(', ')}`))).rows;
}

/** Reads the tree that Fastify prints. It also has routes that are hidden from the documentation. */
function registeredOperations(): string[] {
  const path: string[] = [];
  const tree = api.app.printRoutes().replace('(empty root node)', ''); // there with a route '*'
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

it('has a row for every route of the API', () => {
  const outsideV1 = ['GET /health', 'GET /ready'];
  expect(registeredOperations().sort()).toEqual([...Object.keys(ROUTES), ...outsideV1].sort());
});

it('refuses to start with a route that does not say who may use it', () => {
  const app = fastify();
  const auth = createSupabaseAuth({ url: api.auth.url, publishableKey: '' });
  requireAccess(app, { auth, loadAccount: async () => undefined });
  expect(() => app.get('/open', async () => 'hello')).toThrow('GET /open does not say who');
});

describe.each(Object.entries(ROUTES))('%s', (operation, route) => {
  // Each test reads everything twice, so what the routes before this one left behind would make it slow.
  beforeAll(async () => {
    const tables = await api.database.query(
      `select string_agg(format('app.%I', table_name), ', ') as names
       from information_schema.tables where table_schema = 'app' and table_type = 'BASE TABLE'`,
    );
    await api.database.query(`truncate ${String(tables[0]?.['names'])}`);
  });

  it.each(Object.keys(ROLES) as Role[])('%s', async (role) => {
    const scene = await createScene();
    const caller = await ROLES[role](scene);
    const params = (await route.params?.(scene, caller)) ?? {};
    const [method, path] = operation.split(' ') as ['GET' | 'POST' | 'PATCH' | 'DELETE', string];
    const url = path.replaceAll(/\{(\w+)\}/g, (_, name: string) => params[name] ?? '');
    const body = typeof route.body === 'function' ? await route.body(scene) : route.body;
    const before = await contents();

    const response = await api.call(caller, method, url + (route.query ?? ''), body);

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
