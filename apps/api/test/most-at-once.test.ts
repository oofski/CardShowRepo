import { businessConfig } from '@app/config';
import { disputeEvidence, follows, reports, wantItems } from '@app/db';
import { createLogger } from '@app/observability';
import { createSupabaseAuth } from '@app/providers';
import { type SQL, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { buildApp } from '../src/app.ts';
import { type Bidder, bidTools, SLAB } from './bids-scene.ts';
import { createSteps, type Steps } from './purchase-scene.ts';
import { DAY, LOCAL, type Person, startTestApi, type TestApi } from './test-api.ts';
import { dealTools, times } from './test-deals.ts';

// How many of something one person can have holds exactly, also when a phone sends a lot at the same moment and the
// requests come to two APIs.

const REQUESTS = 12;
/** There is room for so many of them. */
const FREE = 2;

let api: TestApi;
let steps: Steps;
let other: FastifyInstance;
let tools: ReturnType<typeof bidTools>;
let shop: { owner: Person; sellerId: string };
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { connections: REQUESTS });
  steps = createSteps(api, REQUESTS);
  other = await buildApp({
    ...LOCAL,
    ...steps.deps,
    logger: createLogger({ service: 'api', level: 'silent', rawErrorMessages: false }),
    isDatabaseReady: () => Promise.resolve(true),
    serveDocs: false,
    auth: createSupabaseAuth({ url: api.auth.url, publishableKey: 'test' }),
    storage: api.photoStorage,
    adminsNeedSecondFactor: false,
  });
  tools = bidTools(api);
  shop = await tools.addShop();
  const show = { startsAt: new Date(Date.now() - DAY), endsAt: new Date(Date.now() + DAY) };
  await api.addBooth(await api.addShow(show), shop.sellerId);
});
afterAll(async () => {
  await other.close();
  await steps.close();
  await api.close();
});

/** The code of the refusal, or "done". */
async function send(
  index: number,
  who: Person,
  [method, path, payload]: [method: 'POST' | 'PATCH', path: string, body: object],
): Promise<string> {
  const headers = { authorization: `Bearer ${await api.auth.tokenFor(who)}` };
  const app = index % 2 === 0 ? api.app : other;
  const response = await app.inject({ method, url: `/v1${path}`, headers, payload });
  if (response.statusCode < 300) return 'done';
  return response.json<{ error: { code: string } }>().error.code;
}

const publicItems = (count: number) =>
  times(count, () => api.addItem(shop.sellerId, { visibility: 'live', priceCents: 5_000 }));
const lockUser = ({ id }: Person) => sql`select from app.users where id = ${id} for no key update`;
const lockItem = (itemId: string) => sql`select from app.items where id = ${itemId} for update`;
const lockName = (name: string) => sql`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`;

interface Scene {
  who: Person;
  /** What everybody has to wait for before they are counted. */
  lock: SQL;
  /** Something new for each request. */
  requests: Parameters<typeof send>[2][];
}
const bidsOf = (cardIds: string[], { card }: Bidder, amountCents: number): Scene['requests'] =>
  cardIds.map((cardId) => [
    'POST',
    '/bids',
    { cardId, slab: SLAB, amountCents, isAnonymous: true, paymentMethodId: card },
  ]);

const {
  openOffersPerBuyer,
  bids: { openPerBuyer, openCentsPerBuyer },
  moderation: { openReportsPerPerson },
  photos: { perItem, openPerSeller },
  disputes: { photosPerSide },
  plans: { free },
} = businessConfig;
const PHOTO = { contentType: 'image/jpeg', bytes: 1_000 };

/** Each scene begins with two places left. */
const SCENES: Record<string, () => Promise<Scene>> = {
  too_many_offers: async () => {
    const who = await api.addPerson();
    for (const itemId of await publicItems(openOffersPerBuyer - FREE)) {
      await api.addOffer(itemId, { buyerId: who.id });
    }
    const offer = { channel: 'booth', amountCents: 500 };
    const itemIds = await publicItems(REQUESTS);
    return {
      who,
      lock: lockName(`offers of ${who.id}`),
      requests: itemIds.map((itemId) => ['POST', `/items/${itemId}/offers`, offer]),
    };
  },
  too_many_bids: async () => {
    const bidder = await tools.addBidder();
    const { person: who } = bidder;
    await times(openPerBuyer - FREE, () => api.addBid({ buyerId: who.id, amountCents: 100 }));
    const cardIds = await times(REQUESTS, () => api.addCard());
    return { who, lock: lockUser(who), requests: bidsOf(cardIds, bidder, 100) };
  },
  bids_too_high: async () => {
    const bidder = await tools.addBidder();
    const { person: who } = bidder;
    const amountCents = openCentsPerBuyer / 5;
    await times(5 - FREE, () => api.addBid({ buyerId: who.id, amountCents }));
    const cardIds = await times(REQUESTS, () => api.addCard());
    return { who, lock: lockUser(who), requests: bidsOf(cardIds, bidder, amountCents) };
  },
  too_many_wants: async () => {
    const who = await api.addPerson();
    const card = {
      sport: 'golf',
      brand: 'Topps',
      year: '2001',
      setName: 'Golf',
      insertName: '',
      cardNumber: '1',
      variation: '',
      parallel: '',
      player: 'Tiger Woods',
    } as const;
    await api.db.insert(wantItems).values(
      Array.from({ length: businessConfig.wants.perPerson - FREE }, (_, index) => ({
        userId: who.id,
        productKey: `another card ${index}`,
        card,
        copy: 'any' as const,
      })),
    );
    const cardIds = await times(REQUESTS, () => api.addCard());
    await times(REQUESTS, (index) =>
      api.addItem(shop.sellerId, { cardId: cardIds[index] ?? '', visibility: 'live' }),
    );
    return {
      who,
      lock: lockUser(who),
      requests: cardIds.map((cardId) => ['POST', '/wants', { cardId }]),
    };
  },
  too_many_follows: async () => {
    const who = await api.addPerson();
    await api.db.insert(follows).values(
      Array.from({ length: businessConfig.follows.perPerson - FREE }, () => ({
        userId: who.id,
        itemId: crypto.randomUUID(),
        itemTitle: 'A card',
        itemSellerId: shop.sellerId,
      })),
    );
    const itemIds = await publicItems(REQUESTS);
    return {
      who,
      lock: lockUser(who),
      requests: itemIds.map((itemId) => ['POST', '/follows', { itemId }]),
    };
  },
  too_many_reports: async () => {
    const who = await api.addPerson();
    const people = await times(openReportsPerPerson - FREE + REQUESTS, () => api.addPerson());
    await api.db.insert(reports).values(
      people.slice(REQUESTS).map(({ id }) => ({
        reporterId: who.id,
        subject: 'person' as const,
        subjectId: id,
        reportedUserId: id,
        reason: 'scam' as const,
      })),
    );
    return {
      who,
      lock: lockUser(who),
      requests: people
        .slice(0, REQUESTS)
        .map(({ handle }) => ['POST', '/reports', { handle, reason: 'scam' }]),
    };
  },
  'too_many_photos of an item': async () => {
    const itemId = await api.addItem(shop.sellerId);
    await times(perItem - FREE, () => api.addPhoto(itemId, { kind: 'other' }));
    const add: Scene['requests'][number] = [
      'POST',
      `/items/${itemId}/photos`,
      { kind: 'other', ...PHOTO },
    ];
    return {
      who: shop.owner,
      lock: lockItem(itemId),
      requests: Array.from({ length: REQUESTS }, () => add),
    };
  },
  too_many_uploads: async () => {
    const { owner, sellerId } = await tools.addShop();
    const busy = await api.addItem(sellerId);
    const waiting = { kind: 'other', status: 'waiting', rendering: 0 } as const;
    await times(openPerSeller - FREE, () => api.addPhoto(busy, waiting));
    const itemIds = await times(REQUESTS, () => api.addItem(sellerId));
    return {
      who: owner,
      lock: lockName(`photos of ${sellerId}`),
      requests: itemIds.map((id) => ['POST', `/items/${id}/photos`, { kind: 'front', ...PHOTO }]),
    };
  },
  'too_many_photos for a dispute': async () => {
    const { buyer, saleId, itemId } = await dealTools(api).addDeal('shipped');
    const mine = { saleId, userId: buyer.id, side: 'buyer', status: 'ready' } as const;
    const photos = Array.from({ length: photosPerSide - FREE }, () => mine);
    await api.db.insert(disputeEvidence).values(photos);
    const add: Scene['requests'][number] = ['POST', `/sales/${saleId}/evidence`, PHOTO];
    return {
      who: buyer,
      lock: lockItem(itemId),
      requests: Array.from({ length: REQUESTS }, () => add),
    };
  },
  plan_limit: async () => {
    const { owner, sellerId } = await tools.addShop();
    const published = (free.publishedItemLimit ?? 0) - FREE;
    await times(published, () => api.addItem(sellerId, { visibility: 'live' }));
    const itemIds = await times(REQUESTS, () => api.addItem(sellerId));
    return {
      who: owner,
      lock: sql`select from app.seller_accounts where id = ${sellerId} for no key update`,
      requests: itemIds.map((id) => ['PATCH', `/items/${id}`, { version: 1, visibility: 'live' }]),
    };
  },
};

it.each(Object.entries(SCENES))('%s', async (name, addScene) => {
  const { who, lock, requests } = await addScene();
  const running: Promise<string>[] = [];
  await api.asOwner.transaction(async (tx) => {
    await tx.execute(lock);
    running.push(...requests.map((request, index) => send(index, who, request)));
    const isWaiting = sql`datname = current_database() and wait_event_type = 'Lock'`;
    const look = () => api.asOwner.execute(sql`select from pg_stat_activity where ${isWaiting}`);
    const options = { interval: 5, timeout: 20_000 };
    await expect.poll(async () => (await look()).rows.length, options).toBe(REQUESTS);
  });
  const answers = Map.groupBy(await Promise.all(running), (code) => code);
  expect(Object.fromEntries([...answers].map(([code, all]) => [code, all.length]))).toEqual({
    done: FREE,
    [name.split(' ')[0] ?? '']: REQUESTS - FREE,
  });
});
