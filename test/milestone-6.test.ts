import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { gunzipSync } from 'node:zlib';

import { closeErrorReporting, initErrorReporting, reportError } from '@app/observability';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { operationsOf } from '../apps/api/test/permission-table.ts';
import { type Person, startTestApi, type TestApi } from '../apps/api/test/test-api.ts';
import { fillMarket, type Market, psa } from './market-scene.ts';
import { type MarketTools, marketTools, type Shop, type Somebody } from './market-tools.ts';
import { type QuickWorker, startQuickWorker } from './quick-worker.ts';
import { startTestClock, type TestClock } from './test-clock.ts';

// What milestone M6 has to show: the anonymous identity never appears in public responses. A market is filled through
// the routes, and then everything that anyone can read is read and searched. Only Stripe, Supabase and the clock are
// stand-ins.

let api: TestApi;
let clock: TestClock;
let worker: QuickWorker;
let tools: MarketTools;
let market: Market;
/** All that the API has logged, as in production. */
const logs: string[] = [];
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { logs });
  clock = await startTestClock(api.database);
  await clock.goTo(30); // the middle of an hour, so that none gets full by itself
  worker = await startQuickWorker(api);
  tools = marketTools(api, worker);
  market = await fillMarket(api, clock, worker, tools);
});
afterAll(async () => {
  await worker.stop();
  await api.close();
});

/** One column of everything that a query finds, as text. */
const list = async (query: string, values: unknown[] = []): Promise<string[]> =>
  (await api.database.query(query, values)).flatMap((row) => Object.values(row).map(String));

/** What to ask every route that anyone may use. A new one fails the first test until it has a row here. */
const PUBLIC: Record<string, (all: Market) => Promise<string[]> | string[]> = {
  'GET /v1/cards': () => ['/cards', '/cards?q=trout+update&limit=2'],
  'GET /v1/cards/wanted': () => ['/cards/wanted', '/cards/wanted?sport=baseball'],
  'GET /v1/cards/{cardId}': ({ cardIds }) => cardIds.map((id) => `/cards/${id}`),
  'GET /v1/cards/{cardId}/market': ({ cardIds }) => cardIds.map((id) => `/cards/${id}/market`),
  'GET /v1/boxes/{boxId}/market': ({ boxId }) => [`/boxes/${boxId}/market`],
  'GET /v1/cards/{cardId}/comps': ({ cardIds }) =>
    cardIds.flatMap((id) => [
      `/cards/${id}/comps`,
      `/cards/${id}/comps?raw=true`,
      `/cards/${id}/comps?grader=PSA&grade=10&limit=2`,
    ]),
  'GET /v1/cards/{cardId}/sales-history': ({ cardIds }) =>
    cardIds.flatMap((id) => [
      `/cards/${id}/sales-history?range=1y&raw=true`,
      `/cards/${id}/sales-history?range=30d&grader=PSA&grade=10`,
    ]),
  'GET /v1/boxes/{boxId}/sales-history': ({ boxId }) => [`/boxes/${boxId}/sales-history?range=30d`],
  'GET /v1/feed': () => ['/feed', '/feed?limit=2'],
  'GET /v1/listings': ({ cardIds, boxId, showId, boothId }) => [
    '/listings',
    '/listings?q=trout+psa+10&limit=3',
    ...cardIds.map((id) => `/listings?cardId=${id}&grader=PSA&grade=10`),
    `/listings?sealedProductId=${boxId}`,
    `/listings?showId=${showId}`,
    `/listings?boothId=${boothId}`,
  ],
  // Also those that are sold or private, and the buyers, who have no such page.
  'GET /v1/listings/{itemId}': async () =>
    list(`select '/listings/' || id from app.items order by id`),
  // Also of those who keep theirs for themselves, and of everybody who has none.
  'GET /v1/collections/{handle}': async () =>
    list(`select '/collections/' || handle from app.users order by id`),
  'GET /v1/sellers/{handle}/ratings': async () =>
    list(`select '/sellers/' || handle || '/ratings' from app.users order by id`),
  'GET /v1/settings': () => ['/settings'],
  'GET /v1/sitemap': () => ['/sitemap'],
  'GET /v1/shows': () => ['/shows'],
  'GET /v1/shows/{showId}': ({ showId }) => [`/shows/${showId}`],
  'GET /v1/shows/{showId}/booths': ({ showId }) => [`/shows/${showId}/booths`],
  'GET /v1/booths/{boothId}': ({ boothId }) => [`/booths/${boothId}`],
  'POST /v1/waitlist': () => ['/waitlist'],
  'POST /v1/webhooks/stripe': () => ['/webhooks/stripe'],
};

/** An answer with its headers, but without what is new each time: the time and the id of the request. */
function textOf({ statusCode, headers, body }: LightMyRequestResponse): string {
  const { date: _date, 'x-request-id': requestId, ...others } = headers;
  return `${statusCode} ${JSON.stringify(others)} ${body.replaceAll(String(requestId), '')}`;
}

type Answers = Record<string, string>;
/** What someone gets for all of these paths, and for the pages after them. */
async function read(
  who: Person | undefined,
  paths: string[],
  method: 'GET' | 'POST' = 'GET',
): Promise<Answers> {
  const answers: Answers = {};
  for (const path of paths) {
    for (let page: string | undefined = path; page !== undefined;) {
      const response = await tools.send(who, method, page);
      answers[`${method} ${page}`] = textOf(response);
      const { next } = response.json<{ next?: string | null }>();
      page = next ? `${path}${path.includes('?') ? '&' : '?'}after=${next}` : undefined;
    }
  }
  return answers;
}

/** The same paths each time, although there are more people and items later. */
const publicPaths: ['GET' | 'POST', string[]][] = [];
async function readPublic(who?: Person): Promise<Answers> {
  const answers: Answers = {};
  for (const [method, paths] of publicPaths) {
    Object.assign(answers, await read(who, paths, method));
  }
  return answers;
}
/** Only where two readings differ, because each of them is long. */
const compare = (one: Answers, other: Answers) =>
  Object.keys({ ...one, ...other })
    .filter((path) => one[path] !== other[path])
    .map((path) => ({ path, one: one[path], other: other[path] }));

/** What a seller reads who has everything that is bid on, and has accepted nothing. */
const FOR_SELLERS = [
  '/seller/bids',
  '/seller/bids?limit=2',
  '/notifications',
  '/notifications/count',
  '/deals?tab=pending',
  '/deals?tab=closed',
  '/sales?as=seller',
  '/threads?side=selling',
];

const UUID = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/g;
const MOMENT = /\d{4}-\d\d-\d\dT[\d:.]+Z/g;

it('knows every route that anyone may use', async () => {
  const open: string[] = [];
  for (const operation of operationsOf(api.app)) {
    const [method, path] = operation.split(' ') as ['GET' | 'POST', string];
    if (!path.startsWith('/v1')) continue; // the health checks
    const url = path.replaceAll(/\{\w+\}/g, randomUUID()).replace('/v1', '');
    if ((await tools.send(undefined, method, url)).statusCode !== 401) open.push(operation);
  }
  expect(open.toSorted()).toEqual(Object.keys(PUBLIC).toSorted());
});

describe('what everyone reads', () => {
  let before: Answers;
  let forSellers: Answers[];
  /** The two who can sell what is bid on, and have not. */
  const sellers = () => [market.watcher.owner, market.staff];
  const readForSellers = () => Promise.all(sellers().map((who) => read(who, FOR_SELLERS)));

  it('has the bids and sales that this test is about, some with a name and most without', async () => {
    for (const [operation, pathsFor] of Object.entries(PUBLIC)) {
      const method = operation.startsWith('GET') ? 'GET' : 'POST';
      publicPaths.push([method, await pathsFor(market)]);
    }
    before = await readPublic();
    forSellers = await readForSellers();
    const feed = before['GET /feed'] ?? '';
    expect(feed.match(/"buyer":null/g)).toHaveLength(5);
    expect(feed.match(/"buyer":\{"handle":"known_/g)).toHaveLength(2);
    const [trout] = market.cardIds;
    const page = before[`GET /cards/${trout ?? ''}/market`] ?? '';
    expect(page).toContain('"bids":{"count":7,');
    expect(page.match(/"bidder":null/g)).toHaveLength(4);
    expect(page).toContain('"sellers":6'); // the typical price
    expect(forSellers[0]?.['GET /seller/bids']).toContain('"total":11');
  });

  it('has nothing private: no name, address, card, cost, or id of a person, a bid, an offer or a sale', async () => {
    // By what may be there and not by what may not, so that nobody has to think of a new column.
    const shown = new Set(
      await list(`select id from app.cards where seller_id is null union all select id from app.sealed_products
        union all select item_id from app.listings union all select id from app.shows
        union all select id from app.booths union all select id from app.ratings`),
    );
    // A card that nobody can buy is only in the collection of its owner, and nowhere else.
    const kept = new Set(
      await list(`select id from app.items where in_collection_since is not null`),
    );
    const collection = `GET /collections/${market.watcher.owner.handle}`;
    expect(new Set(before[collection]?.match(UUID))).toEqual(kept);
    expect(kept.size).toBe(2);
    for (const [path, answer] of Object.entries(before)) {
      const text = answer.replace(/"next":"[^"]+"/, ''); // the mark of a page can be a sale
      const isShown = (id: string) => shown.has(id) || (path === collection && kept.has(id));
      const ids = text.match(UUID)?.filter((id) => !isShown(id)) ?? [];
      // Only shows and the last look at the bids have a time, and here all of those are full hours.
      const moments = text.match(MOMENT)?.filter((moment) => !moment.endsWith(':00:00.000Z')) ?? [];
      expect({ path, secrets: tools.findSecrets(text), ids, moments }).toEqual({
        path,
        secrets: [],
        ids: [],
        moments: [],
      });
    }
    const people = await list('select id from app.users union all select id from app.addresses');
    for (const answers of forSellers) {
      const text = JSON.stringify(answers);
      expect(tools.findSecrets(text)).toEqual([]);
      expect(people.filter((id) => text.includes(id))).toEqual([]);
      expect(answers['GET /seller/bids']?.match(MOMENT)).toBeNull();
    }
  });

  it('is the same for everyone: signed out or in, a seller, staff, an admin, and the two of a deal', async () => {
    const { bystander, watcher, staff, admin, bidder, shopOfOneBid } = market;
    for (const who of [bystander, watcher.owner, staff, admin, bidder, shopOfOneBid.owner]) {
      expect(compare(before, await readPublic(who))).toEqual([]);
    }
  });

  it('tells the seller who has accepted a bid who that was, and not which other bids are theirs', async () => {
    const { shopOfOneBid, bidder } = market;
    const sales = await read(shopOfOneBid.owner, ['/sales?as=seller']);
    expect(JSON.stringify(sales)).toContain(bidder.handle);
    const bids = await read(shopOfOneBid.owner, ['/seller/bids']);
    expect(tools.findSecrets(JSON.stringify(bids))).toEqual([]);
    const open = await tools.must<{ bids: { id: string }[] }>(bidder, 'GET', '/bids?tab=open');
    expect(open.bids).toHaveLength(1);
    expect(JSON.stringify(bids)).toContain(open.bids[0]?.id);
  });

  /** All ids that a path can have in this place. A route with another one fails until it has a row here. */
  const IDS: Record<string, string> = {
    bidId: 'select id from app.bids',
    boothId: 'select id from app.booths',
    boxId: 'select id from app.sealed_products',
    cardId: 'select id from app.cards',
    disputeId: 'select id from app.disputes',
    evidenceId: 'select id from app.dispute_evidence',
    handle: 'select handle from app.users',
    itemId: 'select id from app.items',
    offerId: 'select id from app.offers',
    saleId: 'select id from app.sales',
    sellerId: 'select id from app.seller_accounts',
    showId: 'select id from app.shows',
    threadId: 'select id from app.threads',
  };
  /** What these routes ask for in the query, all of it. */
  const QUERIES: Record<string, string[]> = {
    'GET /v1/cards/{cardId}/sales-history': [
      '?range=1y&raw=true',
      '?range=30d&grader=PSA&grade=10',
    ],
    'GET /v1/boxes/{boxId}/sales-history': ['?range=90d'],
    'GET /v1/bids': ['?tab=open', '?tab=closed'],
    'GET /v1/deals': ['?tab=pending', '?tab=closed'],
    'GET /v1/sales': ['?as=buyer', '?as=seller'],
    'GET /v1/seller/sold-lately': ['?timeZone=America/Chicago'],
    'GET /v1/threads': ['?side=buying', '?side=selling'],
    'GET /v1/follows': ['?what=items', '?what=sellers', '?what=shows'],
  };

  // Whoever makes an account, for free, can ask much more than someone who is signed out.
  it('tells nothing more to someone with an account who is no part of any deal', async () => {
    const [onHold] = await list(
      `select s.item_id from app.sales s where s.state = 'reserved' and s.is_anonymous`,
    );
    const held = await tools.must(undefined, 'GET', `/listings/${onHold ?? ''}`);
    expect(held).toMatchObject({ isOnHold: true });
    const people = await list('select id from app.users union all select id from app.addresses');
    const { bystander, watcher, staff } = market;
    const team = [watcher.owner.id, staff.id];
    const silent: string[] = [];
    for (const operation of operationsOf(api.app)) {
      const [method, path = ''] = operation.split(' ');
      if (method !== 'GET' || !path.startsWith('/v1') || path.startsWith('/v1/admin/')) continue;
      if (path.startsWith('/v1/me')) continue; // only about themselves
      const name = /\{(\w+)\}/.exec(path)?.[1];
      const ids = name === undefined ? [''] : await list(IDS[name] ?? `no ids for ${name}`);
      let isAnswered = false;
      for (const who of [bystander, watcher.owner, staff]) {
        // The one with items knows what they have paid for them, and who is in the team.
        const isOwn = who !== bystander && /^\/v1\/(items|seller)/.test(path);
        for (const id of ids) {
          for (const query of QUERIES[operation] ?? ['']) {
            const url = path.replace('/v1', '').replace(/\{\w+\}/, id) + query;
            const { statusCode, body } = await tools.send(who, 'GET', url);
            const secrets = tools.findSecrets(
              isOwn ? body.replaceAll(/"costCents":\d+/g, '') : body,
            );
            const others = people.filter(
              (one) => body.includes(one) && !(isOwn && team.includes(one)),
            );
            expect({ url, secrets, others }).toEqual({ url, secrets: [], others: [] });
            expect([200, 403, 404]).toContain(statusCode);
            isAnswered ||= statusCode === 200;
          }
        }
      }
      if (!isAnswered) silent.push(path.replace('/v1', ''));
    }
    // Nobody here has a plan with reports, runs the show, or is a part of one of these deals.
    expect(silent.toSorted()).toEqual([
      '/offers/{offerId}',
      '/sales/{saleId}',
      '/seller/pnl',
      '/seller/pnl/items',
      '/seller/pnl/shows',
      '/shows/{showId}/roster',
      '/threads/{threadId}/messages',
    ]);
  });

  /** These people have made the anonymous bids and purchases now, and nobody else ever has. */
  async function putBehind(bidders: readonly string[], buyers = bidders): Promise<void> {
    const { query } = api.database;
    // One after the other for each card, because nobody has two open bids for the same thing.
    await query(
      `update app.bids set buyer_id = ($1::uuid[])[place], payment_method_ref = 'pm_other'
       from (select id, row_number() over (partition by card_id, sealed_product_id order by id) as place
         from app.bids where is_anonymous) as other where other.id = bids.id`,
      [bidders],
    );
    await query(
      `update app.sales set buyer_id = ($1::uuid[])[1 + place % cardinality($1::uuid[])]
       from (select id, row_number() over (order by id) as place
         from app.sales where is_anonymous) as other where other.id = sales.id`,
      [buyers],
    );
    for (const [table, isOfSale] of [
      ['offers', 'offers.id = s.offer_id'],
      ['reservations', 'reservations.offer_id = s.offer_id'],
      ['threads', 'threads.item_id = s.item_id'],
    ] as const) {
      await query(`update app.${table} set buyer_id = s.buyer_id from app.sales s
        where ${isOfSale} and s.is_anonymous`);
    }
    await query(`update app.ratings set rater_id = case side when 'buyer' then s.buyer_id else rater_id end,
        ratee_id = case side when 'seller' then s.buyer_id else ratee_id end
      from app.sales s where s.id = ratings.sale_id and s.is_anonymous`);
  }

  it('stays the same byte for byte, whoever is behind the anonymous bids and sales', async () => {
    const makePeople = async (account: Parameters<TestApi['addPerson']>[1] = {}) => {
      const people: string[] = [];
      for (let count = 0; count < 12; count += 1) {
        const handle = `a_${randomUUID().slice(0, 8)}`; // before all others in the alphabet
        people.push((await api.addPerson({}, { ...account, handle })).id);
      }
      return people;
    };
    const { watcher, staff } = market;
    const isSame = async () => {
      expect(compare(before, await readPublic())).toEqual([]);
      expect(compare(before, await readPublic(watcher.owner))).toEqual([]);
      for (const [index, answers] of (await readForSellers()).entries()) {
        expect(compare(forSellers[index] ?? {}, answers)).toEqual([]);
      }
    };
    await putBehind(await makePeople());
    await isSame();

    // About whom something is different: suspended, without a level, working for the reader, and blocked in both
    // directions.
    const others = await makePeople({ status: 'suspended', verificationLevel: 0 });
    await api.database.query(
      `insert into app.blocks (blocker_id, blocked_id) select $1, unnest($2::uuid[])
       union all select unnest($2::uuid[]), $1`,
      [watcher.owner.id, others],
    );
    await api.database.query(
      `insert into app.seller_members (seller_id, user_id, role) select $1, unnest($2::uuid[]), 'staff'`,
      [watcher.sellerId, others],
    );
    await putBehind(others);
    await isSame();

    // Those who read it themselves, and one person behind all sales.
    await putBehind(await makePeople(), [watcher.owner.id]);
    expect(compare(before, await readPublic())).toEqual([]);
    expect(compare(before, await readPublic(watcher.owner))).toEqual([]);
    await putBehind(await makePeople(), [staff.id]);
    expect(compare(before, await readPublic(staff))).toEqual([]);
  });
});

/** What a route for bids says no with. */
interface Refusal {
  status: number;
  code: string;
  text: string;
}
const refusalOf = (response: LightMyRequestResponse): Refusal => {
  expect(response.statusCode).toBeGreaterThanOrEqual(400);
  const { error } = response.json<{ error: { code: string; details?: { issue: string }[] } }>();
  const { code, details = [] } = error;
  const issue = code === 'invalid_request' ? details[0]?.issue : undefined;
  return { status: response.statusCode, code: issue ?? code, text: textOf(response) };
};

const OTHER = {
  sport: 'baseball',
  brand: 'Topps',
  year: '2001',
  setName: 'Traded',
  cardNumber: 'T247',
  player: 'Albert Pujols',
};
const post = (who: Person, path: string, body?: Record<string, unknown>) =>
  tools.send(who, 'POST', path, body);

describe('what a route for bids refuses', () => {
  const refusals: Refusal[] = [];
  /** The next answer has to be this refusal. */
  const expectError = async (code: string, answer: Promise<LightMyRequestResponse>) => {
    const refusal = refusalOf(await answer);
    expect(refusal.code).toBe(code);
    refusals.push(refusal);
  };
  let shop: Shop;
  let secret: Somebody;
  let cardId: string;
  let priced: string;
  beforeAll(async () => {
    [shop, secret] = [await tools.addShop(), await tools.addBuyer()];
    await tools.settle();
    const added = await tools.addCopy(shop, { card: OTHER }, { grade: '10', priceCents: 50_000 });
    [cardId, priced] = [added.cardId, added.itemId];
  });
  const bidFor = (grade: string, amountCents = 5_000, isAnonymous = true) => ({
    cardId,
    ...psa(grade),
    amountCents,
    isAnonymous,
  });
  const copyOf = async (grade: string, more: Parameters<MarketTools['addCopy']>[2] = {}) =>
    (await tools.addCopy(shop, { cardId }, { grade, priceCents: null, ...more })).itemId;
  const accept = (bidId: string, itemId: string, who = shop.owner) =>
    post(who, `/bids/${bidId}/accept`, { itemId });

  it('when someone bids', async () => {
    const { bid, mustBid, addBuyer, addPerson, must, settle } = tools;
    await expectError('unknown', bid(secret, { ...bidFor('9'), paymentMethodId: 'pm_none' }));
    await expectError('required', bid(secret, { cardId, amountCents: 5_000, isAnonymous: true }));
    await expectError('not_a_grade', bid(secret, bidFor('11')));
    const box = { sport: 'golf', brand: 'Topps', year: '2024', name: 'Golf', boxType: 'blaster' };
    const { boxId } = await tools.addCopy(shop, { sealedProduct: box });
    const boxBid = { sealedProductId: boxId, amountCents: 5_000, isAnonymous: true };
    await expectError('not_for_a_box', bid(secret, { ...boxBid, ...psa('9') }));
    await expectError('no_barcode', bid(secret, boxBid));
    await expectError('not_found', bid(secret, { ...bidFor('9'), cardId: randomUUID() }));
    await expectError('too_small', bid(secret, bidFor('9', 10)));
    await expectError('too_large', bid(secret, bidFor('9', 100_000_000)));
    await expectError('bids_too_high', bid(secret, bidFor('9', 1_000_001)));
    await expectError('listed_for_less', bid(secret, bidFor('10', 50_000)));

    const bidId = await mustBid(secret, bidFor('9'));
    await expectError('bid_open', bid(secret, bidFor('9', 6_000)));
    await expectError('mixed_names', bid(secret, bidFor('8', 5_000, false)));
    const other = await addBuyer();
    const change = { ...bidFor('9', 6_000), replacesBidId: bidId };
    await expectError('not_found', bid(other, change));
    await expectError('not_found', post(other, `/bids/${bidId}/withdraw`));
    await must(secret, 'POST', `/bids/${bidId}/withdraw`);
    await expectError('bid_closed', bid(secret, change));

    await api.addStaff(shop.sellerId, other);
    await expectError('own_item', bid(other, bidFor('10')));
    const homeless = await addBuyer();
    await api.database.query('update app.addresses set replaced_at = now() where user_id = $1', [
      homeless.id,
    ]);
    await expectError('address_required', bid(homeless, bidFor('9')));

    const many = await addBuyer();
    for (let count = 0; count < 25; count += 1) {
      const slab = { grader: count < 18 ? 'BGS' : 'SGC', grade: String(1 + (count % 18) / 2) };
      await mustBid(many, { ...bidFor('9', 100), slab });
    }
    await expectError('too_many_bids', bid(many, bidFor('9', 100)));

    const poor = await addBuyer(false, 'declined');
    const itemId = await copyOf('7');
    for (const isLast of [false, true]) {
      const answer = await accept(await mustBid(poor, bidFor('7')), itemId);
      await settle();
      if (!isLast) await expectError('pay_first', bid(poor, bidFor('9')));
      const { sale } = answer.json<{ sale: { id: string } }>();
      await must(poor, 'POST', `/sales/${sale.id}/cancel`);
      await settle();
    }
    await expectError('bids_paused', bid(poor, bidFor('9')));
    const nobody = await addPerson();
    await api.database.query('update app.users set verification_level = 0 where id = $1', [
      nobody.id,
    ]);
    const asNobody = { ...bidFor('9'), paymentMethodId: 'pm_none' };
    await expectError('verification_required', post(nobody, '/bids', asNobody));
  });

  it('when a seller accepts', async () => {
    const { mustBid, must, addBuyer, settle } = tools;
    const nine = await mustBid(secret, bidFor('9'));
    const eight = await mustBid(secret, bidFor('8'));
    await expectError('not_found', accept(nine, randomUUID()));
    await expectError('not_found', accept(randomUUID(), priced));
    await expectError('other_card', accept(nine, priced));
    const itemId = await copyOf('9', { visibility: 'private' });
    await expectError('not_sold_online', accept(nine, itemId));
    const publish = { itemIds: [itemId], visibility: 'live' };
    await must(shop.owner, 'POST', '/items/bulk', publish);
    const cheap = await copyOf('9', { priceCents: 1_000 });
    await expectError('above_price', accept(nine, cheap));

    // One answer for all that is in the way on the side of the bidder.
    const { id } = secret;
    const { query } = api.database;
    const setLevel = 'update app.users set verification_level = $2 where id = $1';
    const setAddress = 'update app.addresses set replaced_at = $2 where user_id = $1';
    const answers: Refusal[] = [];
    for (const [change, first, back] of [
      [setLevel, 0, 1],
      [setAddress, new Date(), null],
    ] as const) {
      await query(change, [id, first]);
      answers.push(refusalOf(await accept(nine, itemId)));
      await query(change, [id, back]);
    }
    await query('insert into app.blocks (blocker_id, blocked_id) values ($1, $2)', [
      id,
      shop.owner.id,
    ]);
    answers.push(refusalOf(await accept(nine, itemId)));
    await query('delete from app.blocks where blocker_id = $1', [id]);
    expect(new Set(answers.map(({ text }) => text)).size).toBe(1);
    expect(answers[0]?.code).toBe('bidder_not_ready');
    refusals.push(...answers);

    const helper = await addBuyer();
    await api.addStaff(shop.sellerId, helper);
    const own = await mustBid(helper, bidFor('6'));
    await expectError('own_bid', accept(own, await copyOf('6'), helper));

    const [first, last] = [await copyOf('8'), await copyOf('8')];
    expect((await accept(eight, first)).statusCode).toBe(200);
    await settle();
    await expectError('bid_closed', accept(eight, last));
    const again = await mustBid(await addBuyer(), bidFor('8'));
    await expectError('on_hold', accept(again, first));
  });

  it('while payments are off', async () => {
    const itemId = await copyOf('4');
    const bidId = await tools.mustBid(secret, bidFor('4'));
    api.payments.isOn = false;
    await expectError('payments_off', tools.bid(secret, bidFor('3')));
    await expectError('payments_off', accept(bidId, itemId));
    api.payments.isOn = true;
    await tools.must(secret, 'POST', `/bids/${bidId}/withdraw`);
  });

  it('when a seller reads names and does not sell', async () => {
    const { mustBid, must, addBuyer, addShop, addCopy, settle } = tools;
    shop = await addShop();
    await settle();
    const itemId = (await addCopy(shop, { cardId }, { grade: '5', priceCents: null })).itemId;
    for (let count = 0; count < 2; count += 1) {
      const answer = await accept(await mustBid(await addBuyer(), bidFor('5')), itemId);
      const { sale } = answer.json<{ sale: { id: string } }>();
      await must(shop.owner, 'POST', `/sales/${sale.id}/cancel`);
      await settle();
    }
    await expectError('accepting_paused', accept(await mustBid(secret, bidFor('5')), itemId));
  });

  it('is what the descriptions name, and says nothing about anyone', async () => {
    const { paths } = api.app.swagger() as unknown as {
      paths: Record<string, { post?: { description?: string } } | undefined>;
    };
    const described = ['', '/{bidId}/accept', '/{bidId}/withdraw'].flatMap(
      (path) => paths[`/v1/bids${path}`]?.post?.description?.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [],
    );
    const codes = refusals.map(({ code }) => code);
    expect(described.filter((code) => !codes.includes(code))).toEqual([]);
    const conflicts = refusals.filter(({ status }) => status === 409);
    expect(conflicts.filter(({ code }) => !described.includes(code))).toEqual([]);
    const listed = new Set(await list('select item_id from app.listings'));
    for (const { code, text } of refusals) {
      const ids = text.match(UUID)?.filter((id) => !listed.has(id)) ?? [];
      expect({ code, secrets: tools.findSecrets(text), ids }).toEqual({
        code,
        secrets: [],
        ids: [],
      });
    }
  });
});

it('a seller cannot find out who bids by blocking one person after the other', async () => {
  const { mustBid, must, addBuyer, addShop, addCopy, settle } = tools;
  const [shop, secret, suspect] = [await addShop(), await addBuyer(), await addBuyer()];
  await settle();
  const card = { ...OTHER, cardNumber: 'T1', player: 'Ichiro Suzuki' };
  const { cardId, itemId } = await addCopy(shop, { card }, { grade: '10', priceCents: null });
  const copies = [
    itemId,
    (await addCopy(shop, { cardId }, { grade: '9', priceCents: null })).itemId,
  ];
  const threads: string[] = [];
  for (const person of [suspect, secret]) {
    const hello = { itemId, body: 'Is it still there?' };
    const { thread } = await must<{ thread: { id: string } }>(person, 'POST', '/threads', hello);
    threads.push(thread.id);
  }
  const bids: string[] = [];
  for (const grade of ['10', '9']) {
    const wanted = { cardId, ...psa(grade), amountCents: 5_000, isAnonymous: true };
    bids.push(await mustBid(secret, wanted));
  }
  await clock.goTo(90);
  const listed = await read(shop.owner, ['/seller/bids']);
  for (const threadId of threads) {
    await must(shop.owner, 'POST', '/blocks', { threadId });
    expect(await read(shop.owner, ['/seller/bids'])).toEqual(listed);
  }
  for (const [at, bidId] of bids.entries()) {
    const answer = await post(shop.owner, `/bids/${bidId}/accept`, { itemId: copies[at] });
    expect(answer.statusCode).toBe(200);
  }
});

it('shows bids as they were at the last full hour, whatever happens in the middle of the next one', async () => {
  const { mustBid, must, addBuyer, addShop, addCopy, settle } = tools;
  const [watching, selling] = [await addShop(), await addShop()];
  await settle();
  const card = { ...OTHER, cardNumber: 'T2', player: 'Randy Johnson' };
  const { cardId, itemId } = await addCopy(selling, { card }, { grade: '5', priceCents: null });
  const grades = ['10', '9', '8', '7', '6', '5', '4', '3', '2'];
  for (const grade of grades) {
    await addCopy(watching, { cardId }, { grade, visibility: 'private' });
  }
  /** What everyone sees of the bids, and what a seller sees who has a copy for each. */
  const look = async () => {
    const page = await must<{
      bidsShownAt: string;
      grades: { slab: { grade: string }; bids: { count: number; highest: unknown[] } }[];
    }>(undefined, 'GET', `/cards/${cardId}/market`);
    const { bids } = await must<{
      bids: { id: string; slab: { grade: string }; amountCents: number; bidder: unknown }[];
    }>(watching.owner, 'GET', '/seller/bids?limit=100');
    return {
      at: page.bidsShownAt,
      page: page.grades.flatMap(({ slab, bids: { count, highest } }) =>
        count === 0 ? [] : { grade: slab.grade, count, highest },
      ),
      list: bids.map(({ id, slab, amountCents, bidder }) => ({
        id,
        ...slab,
        amountCents,
        bidder,
      })),
    };
  };
  const news = () => must(watching.owner, 'GET', '/notifications');
  /** Everyone has a grade of their own, so that each bid shows by itself. */
  const addBid = async (grade: string, isAnonymous = true) => {
    const [who, amountCents] = [await addBuyer(!isAnonymous), 1_000 * Number(grade)];
    const terms = { cardId, ...psa(grade), isAnonymous };
    return { who, terms, id: await mustBid(who, { ...terms, amountCents }) };
  };
  await clock.goTo(10);
  await addBid('2'); // over in the middle of the hour
  await clock.goTo(40);
  await addBid('10');
  const [named, changed, renewed, takenBack, accepted, hidden, known] = [
    await addBid('9', false),
    await addBid('8'),
    await addBid('7'),
    await addBid('6'),
    await addBid('5'),
    await addBid('4'),
    await addBid('3', false),
  ];
  await worker.run('bids.tell', {});
  expect([await look(), await news()]).toMatchObject([
    { page: [], list: [] },
    { notifications: [] },
  ]);

  await clock.goTo(48 * 60 + 5);
  // Between the full hour and the news. A lower number than in the list would say that one is over.
  await must(takenBack.who, 'POST', `/bids/${takenBack.id}/withdraw`);
  await worker.run('bids.tell', {});
  let shown = await look();
  expect(shown.page.map(({ grade }) => grade)).toEqual(grades);
  expect(shown.list).toHaveLength(9);
  const told = await news();
  expect(told).toMatchObject({ notifications: [{ kind: 'bid_received', count: 9 }] });

  await clock.goTo(20);
  const newcomer = await addBuyer();
  const suspend = async ({ who }: { who: Somebody }) => {
    const words = { reason: 'scam', note: 'You have sold fakes' };
    const path = `/admin/users/${who.handle}`;
    await must(market.admin, 'PATCH', path, { status: 'suspended', ...words });
  };
  const steps: Record<string, () => Promise<unknown>> = {
    'the time of one is up': () => worker.run('deals.expire', {}),
    'a new one': () =>
      mustBid(newcomer, { cardId, ...psa('2'), amountCents: 50, isAnonymous: true }),
    'another amount': () =>
      mustBid(changed.who, { ...changed.terms, amountCents: 8_800, replacesBidId: changed.id }),
    'a full new time': async () => {
      const again = { ...renewed.terms, amountCents: 7_000, replacesBidId: renewed.id };
      expect((await tools.bid(renewed.who, again)).statusCode).toBe(200);
    },
    'one is taken back': () => must(named.who, 'POST', `/bids/${named.id}/withdraw`),
    'a seller accepts one': () =>
      must(selling.owner, 'POST', `/bids/${accepted.id}/accept`, { itemId }),
    'it is paid': settle,
    'someone without a name is suspended': () => suspend(hidden),
    'the sellers are told': () => worker.run('bids.tell', {}),
    'it is a minute before the full hour': () => clock.goTo(59),
  };
  for (const [step, take] of Object.entries(steps)) {
    await take();
    expect({ step, ...(await look()), told: await news() }).toEqual({ step, ...shown, told });
  }
  // Only a name goes at once.
  await suspend(known);
  const isLeft = ({ grade }: { grade: string }) => grade !== '3';
  shown = { ...shown, page: shown.page.filter(isLeft), list: shown.list.filter(isLeft) };
  expect(await look()).toEqual(shown);

  await clock.goTo(61);
  const after = await look();
  expect(Date.parse(after.at) - Date.parse(shown.at)).toBe(3_600_000);
  expect(after.page.map(({ grade, highest }) => [grade, highest])).toEqual([
    ['8', [{ amountCents: 8_800, bidder: null }]],
    ['7', [{ amountCents: 7_000, bidder: null }]],
    ['2', [{ amountCents: 50, bidder: null }]],
  ]);
  expect(after.list.map(({ grade }) => grade)).toEqual(['8', '7', '2']);
  await worker.run('bids.tell', {});
  expect(await news()).toMatchObject({ notifications: [{ count: 11 }] });
});

describe('what we keep for ourselves', () => {
  it('nothing has gone wrong so far', () => {
    expect(api.reportError.mock.calls).toEqual([]);
  });

  it('an error report has facts about our code, although the error has everything', async () => {
    const reports: string[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        const isZipped = req.headers['content-encoding'] === 'gzip';
        reports.push((isZipped ? gunzipSync(body) : body).toString());
        res.end('{}');
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const dsn = `http://key@127.0.0.1:${(server.address() as AddressInfo).port}/1`;
    initErrorReporting({ dsn, service: 'api', environment: 'test', release: undefined });
    api.reportError.mockImplementation(reportError);

    const { bidder, cardIds, shopOfOneBid } = market;
    const wanted = { cardId: cardIds[1], ...psa('8'), amountCents: 5_000, isAnonymous: true };
    api.payments.disturbNext('listCards', 'not_sent');
    expect((await tools.bid(bidder, wanted)).statusCode).toBe(503);
    const [open] = await list('select id from app.bids where status = $1 limit 1', ['open']);
    const [itemId] = await list(`select id from app.items where seller_id = $1 limit 1`, [
      shopOfOneBid.sellerId,
    ]);
    // Then the bid cannot be saved, and the error quotes all of it.
    await api.database.query('alter table app.bids rename payment_method_ref to gone');
    const answers = [
      await tools.bid(bidder, wanted),
      await post(shopOfOneBid.owner, `/bids/${open ?? ''}/accept`, { itemId }),
    ];
    await api.database.query('alter table app.bids rename gone to payment_method_ref');
    expect(answers.map(({ statusCode }) => statusCode)).toEqual([500, 500]);
    expect(answers.flatMap(({ body }) => tools.findSecrets(body))).toEqual([]);
    await closeErrorReporting();
    server.close();

    const errors = inspect(api.reportError.mock.calls, { depth: 5 });
    expect(errors).toContain(bidder.id);
    expect(tools.findSecrets(errors)).toContain(bidder.cardRef);
    const text = reports.join('\n');
    expect(text.match(/"requestId":/g)).toHaveLength(3);
    expect(tools.findSecrets(text)).toEqual([]);
    expect(text).not.toContain(bidder.id);
  });

  it('neither the log nor a job says who anyone is, and the audit log has nothing but ids', async () => {
    const lines = logs.join('');
    expect(lines).toContain('"route":"/v1/bids/:bidId/accept"');
    expect(tools.findSecrets(lines)).toEqual([]);
    expect(lines.replaceAll(/"requestId":"[^"]+"/g, '').match(UUID)).toBeNull();

    const jobs = await list(`select data::text || coalesce(output::text, '') from pgboss.job`);
    expect(jobs.length).toBeGreaterThan(50);
    expect(tools.findSecrets(jobs.join())).toEqual([]);
    const people = await list('select id from app.users union all select id from app.bids');
    expect(people.filter((id) => jobs.join().includes(id))).toEqual([]);

    const entries = await list('select concat(before, after) from app.audit_log');
    expect(entries.length).toBeGreaterThan(200);
    expect(tools.findSecrets(entries.join())).toEqual([]);
  });
});
