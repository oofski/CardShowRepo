import { randomUUID } from 'node:crypto';

import { createPool, items, sellerMembers, testPairs, users } from '@app/db';
import { createSupabaseAuth, InvalidTokenError } from '@app/providers';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished } from 'vitest';

import { signedOut, signInRequired } from '../src/errors.ts';
import { renderOpenApi } from '../src/openapi.ts';
import { buildBareApp } from './bare-app.ts';
import { ROUTES } from './permission-routes.ts';
import {
  type Caller,
  createScene,
  operationsOf,
  outcomeOf,
  prepare,
  ROLES,
  type Scene,
} from './permission-table.ts';
import type { Person } from './test-api.ts';
import {
  beyondTheDoor,
  everythingIn,
  giveRealNames,
  inTestWorld,
  namesIn,
  type Recorder,
  recordQueries,
  startTwoWorlds,
  type TwoWorlds,
} from './two-worlds.ts';

// The border between the real world and the test world (D73), over every route that there is. A new route is in here by
// itself, because each has a row in permission-routes.ts.

let two: TwoWorlds;
let queries: Recorder;
beforeAll(async () => {
  two = await startTwoWorlds(inject('databaseServerUrl'));
  queries = recordQueries();
});
afterAll(async () => {
  queries.stop();
  await two.close();
});

const ALL = Object.entries(ROUTES);
const PEOPLE = { 'the test buyer': 'buyer', 'the test seller': 'owner' } as const;
type Who = keyof typeof PEOPLE;
const EACH = Object.keys(PEOPLE) as Who[];

it('has every route a second time, and none of them is in the document', async () => {
  const known = operationsOf(two.real.app).filter((operation) => operation.includes('/testing/'));
  const twins = ALL.map(([operation]) => operation.replace(' /v1', ' /v1/testing/{person}'));
  expect(known.toSorted()).toEqual(twins.toSorted());
  const { app } = await buildBareApp({ serveDocs: false });
  const without = await renderOpenApi(app);
  await app.close();
  expect(await renderOpenApi(two.real.app)).toBe(without);
  const { paths } = JSON.parse(without) as { paths: Record<string, object> };
  const about = Object.entries(paths).filter(([path]) => path.includes('testing'));
  expect(about.map(([path, methods]) => [path, Object.keys(methods)])).toEqual([
    ['/v1/admin/testing', ['get', 'post']],
  ]);
});

/** What the test world answers other than the real one, next to payments_off. */
const OTHER_ANSWERS: Record<string, string> = {
  'POST /v1/items/{itemId}/cert-check': '409 check_off', // it has no grader
  // The table puts the file where the real world looks for it.
  'POST /v1/sales/{saleId}/evidence/{evidenceId}/uploaded': '409 not_uploaded',
};
/** Of the test world, with everything in its headers too. */
const answers: string[] = [];
async function askInWorld(scene: Scene, who: Caller, request: Awaited<ReturnType<typeof prepare>>) {
  const response = await scene.api.call(who, request.method, request.url, request.body);
  answers.push(response.body, JSON.stringify(response.headers));
  return response;
}

// R1, and the first half of R3.
describe('a request of the test world', () => {
  let theirNames: string[];
  beforeAll(async () => {
    const { real } = two;
    const { owner, staff, bystander, organizer } = await createScene(real);
    await giveRealNames(real, owner, staff, bystander, organizer);
    theirNames = await namesIn(real);
  });

  describe.each(ALL)('%s', (operation, route) => {
    it.each(EACH)(
      'asks the real one for the account at the door and for nothing else: %s',
      async (name) => {
        const { real, world } = two;
        const scene = await createScene(world);
        const who = await ROLES[PEOPLE[name]](scene);
        const request = await prepare(scene, operation, route, who);
        await world.call(who, 'GET', '/v1/me'); // so that they have their door
        const before = await everythingIn(real);
        queries.start();

        const response = await askInWorld(scene, who, request);

        const asked = queries.sentTo(real.database);
        expect(asked.length).toBeGreaterThan(0); // otherwise the recorder is broken
        expect(beyondTheDoor(asked)).toEqual([]);
        expect(await everythingIn(real)).toEqual(before);
        // Otherwise it could be refused before it has asked for anything, and would prove nothing.
        const allowed = [
          route.expected[PEOPLE[name]],
          '409 payments_off',
          OTHER_ANSWERS[operation],
        ];
        expect(allowed).toContain(outcomeOf(response));
      },
    );
  });

  it('had no answer with an id, a handle, a name or an address of the real one', () => {
    const all = answers.join('\n');
    expect(answers.length).toBeGreaterThan(ALL.length * 4 - 1);
    expect(theirNames.length).toBeGreaterThan(20);
    expect(theirNames.filter((name) => all.includes(name))).toEqual([]);
  });
});

const ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
const HANDLE = /\bu_[0-9a-f]{8}_[0-9a-f]{4}\b|\binvited_seller\b/g;
const EMAIL = /\bperson\d+@example\.com\b/g;
/** The same request with things that nobody has ever had. */
const madeUp = (text: string) => {
  const others = new Map<string, string>();
  const other = (make: () => string) => (found: string) => {
    const known = others.get(found) ?? make();
    others.set(found, known);
    return known;
  };
  return text
    .replaceAll(ID, other(randomUUID))
    .replaceAll(
      HANDLE,
      other(() => `u_${randomUUID().slice(0, 13).replace('-', '_')}`),
    )
    .replaceAll(
      EMAIL,
      other(() => `${randomUUID()}@example.com`),
    );
};
/** An answer without what is different each time. */
const plain = (text: string) =>
  text
    .replaceAll(ID, 'ID')
    .replaceAll(HANDLE, 'HANDLE')
    .replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TIME');

// R3, the other half.
describe('something of the real world, in the test world', () => {
  it.each(ALL)('is like something made up: %s', async (operation, route) => {
    const { real, world } = two;
    for (const role of Object.values(PEOPLE)) {
      const theirs = await createScene(real);
      const request = await prepare(theirs, operation, route, await ROLES[role](theirs));
      const sent = JSON.stringify([request.url, request.body ?? null]);
      if (madeUp(sent) === sent) continue; // nothing of anybody is in it
      const [url, body] = JSON.parse(madeUp(sent)) as [string, typeof request.body | null];
      const who = await ROLES[role](await createScene(world));
      await world.call(who, 'GET', '/v1/me');
      const before = await everythingIn(real);
      const foreign = await world.call(who, request.method, request.url, request.body);
      const unknown = await world.call(who, request.method, url, body ?? undefined);
      expect([foreign.statusCode, plain(foreign.body)]).toEqual([
        unknown.statusCode,
        plain(unknown.body),
      ]);
      expect(await everythingIn(real)).toEqual(before);
    }
  });

  it('is nobody whom a shop can invite or a search can find', async () => {
    const { real, world, pair } = two;
    const stranger = await real.addPerson({}, { displayName: 'Somebody Real' });
    const shop = await real.addSeller(stranger);
    const itemId = await real.addItem(shop, { visibility: 'live', priceCents: 1_000 });
    const before = await everythingIn(real);
    const say = (method: 'GET' | 'POST', path: string, body?: Record<string, unknown>) =>
      world.call({ ...stranger, id: pair.seller.id }, method, `/v1${path}`, body);
    const invited = await say('POST', '/seller/invites', { email: stranger.email });
    expect(invited.statusCode).toBe(201);
    for (const path of [
      `/listings/${itemId}`,
      `/items/${itemId}`,
      `/collections/${stranger.handle}`,
    ]) {
      expect(outcomeOf(await say('GET', path))).toBe('404 not_found');
    }
    const bySeller = await say('GET', `/listings?seller=${stranger.handle}`);
    expect(bySeller.json()).toMatchObject({ listings: [] });
    expect(await everythingIn(real)).toEqual(before);
    expect((await real.call(stranger, 'GET', '/v1/notifications')).body).not.toContain('invited');
  });
});

// R4.
describe('the door', () => {
  interface Try {
    who: Caller;
    /** Whom they say they are. */
    as: string;
    outcome: string;
  }
  const OVER = '403 testing_over';
  const NOT_IN = '401 sign_in_required';
  let tries: Record<string, Try>;

  /** Somebody who has two people in the test world, so that nothing but their rights is missing. */
  async function withPair(person: Person): Promise<{ who: Person; as: string }> {
    const buyer = await two.world.addPerson();
    const seller = await two.world.addPerson();
    await two.addPair(person.id, buyer.id, seller.id);
    return { who: person, as: buyer.id };
  }

  beforeAll(async () => {
    const { real, pair, admin } = two;
    const { auth, db, asOwner } = real;
    const addAdmin = (values = {}) =>
      real.addPerson({ hasSecondFactor: true }, { isAdmin: true, ...values });
    const scene = await createScene(real);
    const role = async (name: keyof typeof ROLES) => withPair((await ROLES[name](scene)) as Person);
    const signedOut = await withPair(await addAdmin());
    const token = await auth.tokenFor(signedOut.who);
    const later = new Date(Date.now() + 60_000);
    await db.update(users).set({ signedOutAt: later }).where(eq(users.id, signedOut.who.id));
    const takenOff = await withPair(await addAdmin());
    await asOwner.update(users).set({ isAdmin: false }).where(eq(users.id, takenOff.who.id));
    const colleague = await withPair(await addAdmin());
    const withoutPair = await addAdmin();
    const real1 = { who: admin, outcome: OVER };
    tries = {
      'without a token': { who: undefined, as: pair.buyer.id, outcome: NOT_IN },
      'with a bad token': { who: { ...admin, token: 'a.b.c' }, as: pair.buyer.id, outcome: NOT_IN },
      'an admin whose session is over': { ...(await role('signedOutAdmin')), outcome: NOT_IN },
      'an admin who has signed out everywhere': {
        ...signedOut,
        who: { ...signedOut.who, token },
        outcome: NOT_IN,
      },
      'a buyer': { ...(await role('buyer')), outcome: OVER },
      'a seller': { ...(await role('owner')), outcome: OVER },
      'the staff of a seller': { ...(await role('staff')), outcome: OVER },
      'somebody without an account': {
        who: auth.addUser({ hasSecondFactor: true }),
        as: pair.buyer.id,
        outcome: OVER,
      },
      'an admin without the second step': { ...(await role('adminWithoutFactor')), outcome: OVER },
      'an admin whose second step is old': { ...(await role('adminWithOldCode')), outcome: OVER },
      'a suspended admin': { ...(await role('suspendedAdmin')), outcome: OVER },
      'one who was just taken off': { ...takenOff, outcome: OVER },
      'an admin without a pair': { who: withoutPair, as: pair.buyer.id, outcome: OVER },
      'an admin as a person of a colleague': { ...real1, as: colleague.as },
      'an admin as themselves': { ...real1, as: admin.id },
      'an admin as somebody real': { ...real1, as: scene.bystander.id },
      'an admin as nobody': { ...real1, as: randomUUID() },
      'an admin with no id at all': { ...real1, as: 'buyer' },
      // Of the pair, but nobody in the test world: a first start that broke in the middle, or a new test database.
      'an admin whose people are gone': await (async () => {
        const who = await addAdmin();
        const as = randomUUID();
        await two.addPair(who.id, as);
        return { who, as, outcome: OVER };
      })(),
      'an admin whose test person is put away': await (async () => {
        const { who, as } = await withPair(await addAdmin());
        await two.world.db.update(users).set({ status: 'suspended' }).where(eq(users.id, as));
        return { who, as, outcome: OVER };
      })(),
    };
  });

  it.each(ALL)('is shut for everybody else, and nothing changes: %s', async (operation, route) => {
    const { real, world, askAs } = two;
    const scene = await createScene(world);
    const { method, url, body } = await prepare(scene, operation, route, scene.owner);
    const before = [await everythingIn(real), await everythingIn(world)];
    const found: Record<string, unknown> = {};
    for (const [name, { who, as }] of Object.entries(tries)) {
      found[name] = outcomeOf(await askAs(who, as, method, url, body));
    }
    expect(found).toEqual(
      Object.fromEntries(Object.entries(tries).map(([name, { outcome }]) => [name, outcome])),
    );
    expect([await everythingIn(real), await everythingIn(world)]).toEqual(before);
  });

  it('is open for both people of an admin, and only for as long as they are one', async () => {
    const { real, world, admin, pair, askAs } = two;
    for (const { id, handle } of [pair.buyer, pair.seller]) {
      expect((await askAs(admin, id, 'GET', '/v1/me')).json()).toMatchObject({ id, handle });
    }
    const other = await withPair(
      await real.addPerson({ hasSecondFactor: true }, { isAdmin: true }),
    );
    const look = async () => outcomeOf(await askAs(other.who, other.as, 'GET', '/v1/listings'));
    expect(await look()).toBe(200);
    await world.db.update(users).set({ status: 'active' }).where(eq(users.id, other.as));
    await real.asOwner.update(users).set({ isAdmin: false }).where(eq(users.id, other.who.id));
    expect(await look()).toBe(OVER);
  });

  it('never ends the sign-in of the admin: "sign out" of a test person changes nothing for them', async () => {
    const { real, admin, pair, askAs } = two;
    const token = await real.auth.tokenFor(admin);
    const who = { ...admin, token };
    const before = await everythingIn(real);
    const { '/logout': asked = 0 } = real.auth.requests;
    for (const { id } of [pair.buyer, pair.seller]) {
      expect((await askAs(who, id, 'POST', '/v1/me/sign-out')).statusCode).toBe(204);
      for (const path of ['/v1/me', '/v1/invites', '/v1/deals?tab=pending', '/v1/cards']) {
        expect([path, (await askAs(who, id, 'GET', path)).statusCode]).toEqual([path, 200]);
      }
    }
    expect((await real.call(who, 'GET', '/v1/admin/overview')).statusCode).toBe(200);
    expect(real.auth.requests['/logout'] ?? 0).toBe(asked);
    expect(await everythingIn(real)).toEqual(before);
  });

  it('never answers 401 for what is behind it, and the app would forget the real sign-in', async () => {
    const { real, admin, pair } = two;
    const { testWorld } = real;
    if (testWorld === undefined) throw new Error('There is no test world');
    const pool = createPool(real.database.config, {
      applicationName: 'test',
      onConnectionError: () => {},
    });
    const auth = createSupabaseAuth({ url: real.auth.url, publishableKey: 'test' });
    const authorization = `Bearer ${await real.auth.tokenFor(admin)}`;
    const found = [];
    // Nothing there throws one today. The photos stand for whatever does next year.
    for (const error of [signedOut(), signInRequired(), new InvalidTokenError('expired')]) {
      const createViewLinks = () => Promise.reject(error);
      const storage = { ...testWorld.opened.storage, createViewLinks };
      const { app } = await buildBareApp({
        pool,
        auth,
        testWorld: { ...testWorld.opened, storage },
        adminsNeedSecondFactor: true,
        serveDocs: false,
      });
      const url = inTestWorld(pair.seller.id, '/v1/items');
      found.push(outcomeOf(await app.inject({ url, headers: { authorization } })));
      await app.close();
    }
    await pool.end();
    expect(found).toEqual([OVER, OVER, OVER]);
  });

  it('gives nobody in the test world the rights of an admin', async () => {
    const { admin, pair, askAs } = two;
    const asked = await askAs(admin, pair.buyer.id, 'POST', '/v1/me/team');
    expect(asked.json()).toMatchObject({ isOnTeam: false });
    for (const path of ['/v1/admin/overview', '/v1/admin/testing']) {
      expect(outcomeOf(await askAs(admin, pair.buyer.id, 'GET', path))).toBe('403 forbidden');
    }
  });

  it('counts what an admin asks there apart from what they ask as themselves', async () => {
    const [few, many] = [[{ max: 3, seconds: 3_600 }], [{ max: 1_000_000, seconds: 60 }]];
    const { businessConfig } = await import('@app/config');
    const limits = { ...businessConfig.limits, person: many, address: few };
    const own = await startTwoWorlds(inject('databaseServerUrl'), {
      limits: { ...limits, routes: { ...limits.routes, searches: few } },
    });
    onTestFinished(() => own.close());
    const { real, admin, pair, askAs } = own;
    const search = (id: string) => askAs(admin, id, 'GET', '/v1/listings?q=topps');
    const statuses = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await search(pair.buyer.id)).statusCode);
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect((await search(pair.seller.id)).statusCode).toBe(200); // another person
    expect((await real.call(admin, 'GET', '/v1/listings?q=topps')).statusCode).toBe(200);
  });
});

it('keeps the team of a shop, its limits and its profit as in the real app', async () => {
  const { world, pair, admin, askAs } = two;
  const as = (
    person: { id: string },
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
  ) => askAs(admin, person.id, method, `/v1${path}`, body);
  const invite = await as(pair.seller, 'POST', '/seller/invites', { email: pair.buyer.email });
  expect(invite.statusCode).toBe(201);
  const { id } = invite.json<{ id: string }>();
  expect((await as(pair.buyer, 'POST', `/invites/${id}/accept`)).statusCode).toBe(200);
  expect((await as(pair.buyer, 'GET', '/me')).json()).toMatchObject({
    sellers: [{ role: 'staff', plan: 'team' }],
  });
  expect((await as(pair.seller, 'GET', '/seller/pnl/shows')).statusCode).toBe(200);
  await world.db.delete(sellerMembers).where(eq(sellerMembers.userId, pair.buyer.id));
});

it('has nobody real in the pair, and nothing of the real world in the test tables', async () => {
  const { real, world, pair } = two;
  const [row] = await real.db.select().from(testPairs).where(eq(testPairs.buyerId, pair.buyer.id));
  expect(row).toMatchObject({ buyerId: pair.buyer.id, sellerId: pair.seller.id });
  expect(await world.db.select().from(testPairs)).toEqual([]);
  const ids = new Set((await real.db.select({ id: items.id }).from(items)).map((one) => one.id));
  const theirs = await world.db.select({ id: items.id }).from(items);
  expect(theirs.filter(({ id }) => ids.has(id))).toEqual([]);
  expect(inTestWorld('x', '/v1/me')).toBe('/v1/testing/x/me');
});
