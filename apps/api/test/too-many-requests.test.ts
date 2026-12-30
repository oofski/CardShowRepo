import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { businessConfig, type LimitedRoute } from '@app/config';
import { items } from '@app/db';
import { count, eq } from 'drizzle-orm';
import type { FastifyContextConfig, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, expect, inject, it } from 'vitest';

import { type Count, createLimiter } from '../src/limits.ts';
import { ROUTES } from './permission-routes.ts';
import {
  contentsOf,
  createScene,
  outcomeOf,
  prepare,
  removeAll,
  type Role,
  ROLES,
} from './permission-table.ts';
import { startTestApi, type TestApi } from './test-api.ts';

const { limits } = businessConfig;
const DAY_MS = 24 * 60 * 60_000;

/** A kind without a line here does not compile, and one with a route too few fails the first test. */
const ROUTES_OF: Record<LimitedRoute, string[]> = {
  searches: ['GET /v1/listings', 'GET /v1/cards'],
  scans: ['POST /v1/scan/cert', 'POST /v1/scan/upc'],
  imports: ['POST /v1/items/import', 'POST /v1/admin/cards/import'],
  photos: [
    'POST /v1/items/{itemId}/photos',
    'POST /v1/items/{itemId}/photos/{photoId}/uploaded',
    'PATCH /v1/items/{itemId}/photos/{photoId}',
    'POST /v1/items/{itemId}/photos/{photoId}/white',
    'POST /v1/sales/{saleId}/evidence',
    'POST /v1/sales/{saleId}/evidence/{evidenceId}/uploaded',
  ],
  offers: ['POST /v1/items/{itemId}/offers'],
  bids: ['POST /v1/bids'],
  bidAnswers: ['POST /v1/bids/{bidId}/accept'],
  messages: ['POST /v1/threads/{threadId}/messages'],
  conversations: ['POST /v1/threads'],
  reports: ['POST /v1/reports'],
  handles: ['POST /v1/me'],
  payments: [
    'POST /v1/seller/refresh',
    'POST /v1/seller/onboarding',
    'POST /v1/subscriptions',
    'POST /v1/subscriptions/portal',
    'POST /v1/subscriptions/cancel',
    'POST /v1/sales/{saleId}/pay',
  ],
  savedCards: ['GET /v1/me/payment-methods', 'DELETE /v1/me/payment-methods/{paymentMethodId}'],
  newCards: ['POST /v1/me/payment-methods'],
  devices: ['POST /v1/me/devices'],
  graderChecks: ['POST /v1/items/{itemId}/cert-check'],
  adminActions: [
    'PATCH /v1/admin/users/{handle}',
    'PATCH /v1/admin/sellers/{handle}',
    'PATCH /v1/admin/cards/{cardId}',
    'POST /v1/admin/cards/{cardId}/join',
    'POST /v1/admin/items/{itemId}/removal',
    'DELETE /v1/admin/items/{itemId}/removal',
    'POST /v1/admin/ratings/{ratingId}/removal',
    'POST /v1/admin/reports/{reportId}/decision',
    'POST /v1/admin/notices/{noticeId}/decision',
    'POST /v1/admin/disputes/{disputeId}/decision',
    'POST /v1/admin/waitlist/file',
    'POST /v1/admin/waitlist/removal',
    'POST /v1/admin/changes',
    'PATCH /v1/admin/changes/{changeId}',
    'DELETE /v1/admin/changes/{changeId}',
    'POST /v1/admin/team/{handle}',
    'DELETE /v1/admin/team/{handle}',
    'POST /v1/admin/testing',
  ],
};

let api: TestApi;
/** The clock of the limits. */
let now = 0;
let counted: (readonly Count[])[] = [];
beforeAll(async () => {
  const limiter = createLimiter(() => now);
  api = await startTestApi(inject('databaseServerUrl'), {
    adminsNeedSecondFactor: true,
    limits,
    limiter: {
      take: (counts) => {
        counted.push(counts);
        return limiter.take(counts);
      },
    },
  });
});
afterAll(() => api.close());
beforeEach(() => {
  now += 2 * DAY_MS; // everybody begins anew
  counted = [];
});

/** The same route for something that does not exist. */
function unknown(operation: string) {
  const [method, path] = operation.split(' ') as [Parameters<TestApi['call']>[1], string];
  const url = path.replace('{handle}', 'nobody_here').replaceAll(/\{\w+\}/g, () => randomUUID());
  return { method, url };
}
const askUnknown = (who: Parameters<TestApi['call']>[0], operation: string) => {
  const { method, url } = unknown(operation);
  return api.call(who, method, url);
};

interface Refusal {
  error: { message: string; requestId: string };
}
const wait = (response: LightMyRequestResponse) => [
  outcomeOf(response),
  Number(response.headers['retry-after']),
];

it('counts each route as somebody has decided it, and the hook of the provider not at all', async () => {
  const person = await api.addPerson();
  const kinds: Record<string, string[]> = {};
  for (const operation of Object.keys(ROUTES)) {
    counted = [];
    await askUnknown(person, operation);
    kinds[operation] = counted.flat().map(({ key }) => key.replace(person.id, 'person'));
  }
  const kindOf = new Map(
    Object.entries(ROUTES_OF).flatMap(([kind, routes]) => routes.map((route) => [route, kind])),
  );
  const expected = Object.keys(ROUTES).map((operation) => {
    const kind = kindOf.get(operation);
    if (operation === 'POST /v1/webhooks/stripe') return [operation, []];
    return [operation, kind === undefined ? ['person'] : ['person', `person ${kind}`]];
  });
  expect(kinds).toEqual(Object.fromEntries(expected));
});

it('counts strangers only by their address, because all of a hall would share the limit of a kind', async () => {
  for (const operation of Object.keys(ROUTES)) await askUnknown(undefined, operation);
  expect(new Set(counted.flat().map(({ key }) => key))).toEqual(new Set(['from 127.0.0.1']));
  counted = [];
  const url = '/v1/listings?limit=1';
  const [{ max } = { max: 0 }] = limits.routes.searches;
  for (let n = 0; n <= max; n += 1) {
    expect((await api.app.inject({ url, remoteAddress: '203.0.113.7' })).statusCode).toBe(200);
  }
});

it.each(
  (Object.keys(limits.routes) as LimitedRoute[]).flatMap((kind) =>
    ROUTES_OF[kind].map((operation) => [kind, operation] as const),
  ),
)('%s: %s', async (kind, operation) => {
  await removeAll(api); // so that comparing everything is quick
  const route = ROUTES[operation];
  if (route === undefined) throw new Error('No such route');
  const roles = (Object.keys(ROLES) as Role[]).filter((one) => one !== 'anonymous');
  const role =
    roles.find((one) => typeof route.expected[one] === 'number') ??
    // This API has no test world, so the one who may start testing hears that.
    roles.find((one) => route.expected[one] === '409 testing_off');
  if (role === undefined) throw new Error('Nobody may use this route');
  const [first] = limits.routes[kind].toSorted((a, b) => a.max - b.max);
  if (first === undefined) throw new Error('No limit');
  const scene = await createScene(api);
  const caller = await ROLES[role](scene);

  const asked = await Promise.all(
    Array.from({ length: first.max }, () => askUnknown(caller, operation)),
  );
  expect(asked.filter(({ statusCode }) => statusCode === 429)).toEqual([]);

  const request = await prepare(scene, operation, route, caller);
  const send = () => api.call(caller, request.method, request.url, request.body);
  const before = await contentsOf(api);
  const seconds = Math.ceil(first.seconds / first.max);
  const refused = await send();
  expect(wait(refused)).toEqual(['429 too_many_requests', seconds]);
  // Whoever reads it waits long enough.
  const inWords = /Try again in (\d+) (second|minute)s?$/.exec(
    refused.json<Refusal>().error.message,
  );
  const unit = inWords?.[2] === 'minute' ? 60 : 1;
  expect(Math.ceil(seconds / unit)).toBe(Number(inWords?.[1]));
  expect(await contentsOf(api)).toEqual(before);
  // They can still do everything else.
  expect((await api.call(caller, 'GET', '/v1/shows')).statusCode).toBe(200);

  now += (first.seconds / first.max) * 1_000; // room for one more, and not for two
  expect(outcomeOf(await send())).toBe(route.expected[role]);
  expect(wait(await send())).toEqual(['429 too_many_requests', seconds]);
  // Nobody else has noticed anything.
  const others = await createScene(api);
  const other = await ROLES[role](others);
  const same = await prepare(others, operation, route, other);
  const answer = await api.call(other, same.method, same.url, same.body);
  expect(answer.statusCode).not.toBe(429);
});

it('refuses before it looks at the account or the item, so the answer tells nothing', async () => {
  const [seller, buyer, suspended] = [
    await api.addPerson(),
    await api.addPerson(),
    await api.addPerson({}, { status: 'suspended' }),
  ];
  const itemId = await api.addItem(await api.addSeller(seller), { visibility: 'live' });
  const offer = { channel: 'booth', amountCents: 1_000 };
  const ask = async (who: typeof buyer, id: string) =>
    api.call(who, 'POST', `/v1/items/${id}/offers`, offer);
  for (const who of [buyer, suspended]) {
    await Promise.all(Array.from({ length: 60 }, () => ask(who, randomUUID())));
  }
  const newcomer = api.auth.addUser();
  await Promise.all(Array.from({ length: 60 }, () => askUnknown(newcomer, 'POST /v1/bids')));
  const answers = [
    await ask(buyer, itemId),
    await ask(buyer, randomUUID()),
    await ask(suspended, itemId),
    await askUnknown(newcomer, 'POST /v1/bids'),
  ];
  const bodies = answers.map((answer) => {
    const { error } = answer.json<Refusal>();
    return { ...error, status: answer.statusCode, requestId: 'one' };
  });
  expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
  expect(bodies[0]).toMatchObject({ status: 429, code: 'too_many_requests' });
});

it('counts everything that one person asks, wherever they are', async () => {
  const [person, other] = [await api.addPerson(), await api.addPerson()];
  const [{ max } = { max: 0 }] = limits.person;
  const token = await api.auth.tokenFor(person);
  const ask = (n: number) =>
    api.app.inject({
      url: n % 2 === 0 ? '/v1/notifications/count' : '/v1/shows?sellerId=wrong',
      headers: { authorization: `Bearer ${token}` },
      remoteAddress: `203.0.113.${n % 250}`,
    });
  const asked = await Promise.all(Array.from({ length: max }, (_, n) => ask(n)));
  expect(asked.filter(({ statusCode }) => statusCode === 429)).toEqual([]);
  expect(wait(await ask(0))).toEqual(['429 too_many_requests', 1]);
  expect(wait(await ask(1))).toEqual(['429 too_many_requests', 1]);
  expect((await api.call(other, 'GET', '/v1/notifications/count')).statusCode).toBe(200);
});

it('lets one stranger use up what the strangers in a hall share, and nobody who is signed in', async () => {
  const [{ max } = { max: 0 }] = limits.address;
  const person = await api.addPerson();
  const signedIn = { authorization: `Bearer ${await api.auth.tokenFor(person)}` };
  const forged = { authorization: `Bearer ${await api.auth.tokenFor(person)}x` };
  const ask = (remoteAddress: string, url = '/v1/me', headers = {}) =>
    api.app.inject({ url, headers, remoteAddress });
  for (const [hall, elsewhere] of [
    [() => '203.0.113.7', '203.0.113.8'],
    // In IPv6 one phone has more addresses than there are people.
    [(n: number) => `2001:db8:1:2:${(n % 60_000).toString(16)}::1`, '2001:db8:1:3::1'],
  ] as const) {
    // Half of them with a token that is no good.
    const asked = await Promise.all(
      Array.from({ length: max }, (_, n) => ask(hall(n), '/v1/me', n % 2 === 0 ? forged : {})),
    );
    expect(asked.filter(({ statusCode }) => statusCode !== 401)).toEqual([]);
    for (const url of ['/v1/me', '/v1/shows', '/v1/listings']) {
      expect(outcomeOf(await ask(hall(1), url))).toBe('429 too_many_requests');
      expect(outcomeOf(await ask(hall(2), url, forged))).toBe('429 too_many_requests');
      expect((await ask(hall(3), url, signedIn)).statusCode).toBe(200);
      expect((await ask(elsewhere, url)).statusCode).toBe(url === '/v1/me' ? 401 : 200);
    }
  }
});

it('tells an admin which network it sees, to compare with what their phone says', async () => {
  const admin = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
  const headers = { authorization: `Bearer ${await api.auth.tokenFor(admin)}` };
  for (const [remoteAddress, yourNetwork] of [
    ['203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2::3', '2001:db8:1:2'],
  ] as const) {
    const answer = await api.app.inject({ url: '/v1/admin/overview', headers, remoteAddress });
    expect(answer.json()).toMatchObject({ yourNetwork });
  }
});

it('ignores a token that is no good where nobody needs one', async () => {
  const claims = api.auth.claimsFor(await api.addPerson());
  const old = await api.auth.sign({ ...claims, exp: 1, iat: 0 });
  counted = [];
  for (const token of [old, 'nonsense', '']) {
    const headers = { authorization: `Bearer ${token}` };
    expect((await api.app.inject({ url: '/v1/shows', headers })).statusCode).toBe(200);
  }
  api.auth.mode = 'down';
  const unknownKey = await api.auth.sign(claims, { kid: 'new' });
  const headers = { authorization: `Bearer ${unknownKey}` };
  expect((await api.app.inject({ url: '/v1/shows', headers })).statusCode).toBe(200);
  api.auth.mode = 'ok';
  expect(counted.flat().map(({ key }) => key)).toEqual(Array(4).fill('from 127.0.0.1'));
  expect(api.reportError).not.toHaveBeenCalled();
});

it('saves 200 items that a phone without a connection has kept', async () => {
  const owner = await api.addPerson();
  const sellerId = await api.addSeller(owner);
  const card = { sport: 'baseball', brand: 'Topps', year: '2024', setName: 'Chrome' };
  const send = (n: number, clientId: string) =>
    api.call(owner, 'POST', '/v1/items', {
      clientId,
      card: { ...card, player: `Player ${n}`, cardNumber: String(n) },
    });
  const refused: (number | string)[] = [];
  await Promise.all(
    Array.from({ length: 200 }, async (_, n) => {
      const clientId = randomUUID();
      for (;;) {
        const answer = await send(n, clientId);
        if (answer.statusCode < 300) return;
        refused.push(outcomeOf(answer));
        if (answer.headers['retry-after'] === undefined) return;
        await sleep(200); // as the app does, only not for so long
      }
    }),
  );
  // On a busy machine some wait too long for the database, and are sent again.
  expect(refused.filter((outcome) => outcome !== '503 unavailable')).toEqual([]);
  const saved = api.db.select({ count: count() }).from(items).where(eq(items.sellerId, sellerId));
  expect(await saved).toEqual([{ count: 200 }]);
});

it('takes only a kind that has a limit', () => {
  // @ts-expect-error -- so a mistake in a route does not compile
  const wrong: FastifyContextConfig = { limit: 'offer' };
  const right: FastifyContextConfig[] = [{ limit: 'offers' }, { limit: 'none' }];
  expect([wrong, ...right]).toHaveLength(3);
});
