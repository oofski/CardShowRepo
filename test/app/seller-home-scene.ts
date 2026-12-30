import type { Page } from '@playwright/test';

import type { Answer } from '../../apps/web/src/api/call.ts';
import type { BidForSeller, Listing } from '../../apps/web/src/api/schema.ts';
import { createScene, type Known } from './home-scene.ts';
import type { People, Person, World } from './person.ts';

// A seller in the middle of a show, for the tests of their Home: offers wait, cards were sold, and people want some.

export type Lately = Answer<'GET /v1/seller/sold-lately'>;
export type Wanted = Answer<'GET /v1/cards/wanted'>['cards'][number];

/** Noon in Chicago, so many days ago. Today it is a moment ago, or the test would sell something in the future at 9 AM. */
export const daysAgo = (days: number): Date => {
  if (days === 0) return new Date();
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago' }).format(new Date());
  return new Date(Date.parse(`${day}T18:00:00Z`) - days * 86_400_000);
};

/** Sales at the booth of any day, as [days ago, dollars, and what the card had cost]. A request can only sell a card now. */
export async function addSales(
  world: World,
  seller: Person,
  sales: readonly (readonly [ago: number, dollars: number, cost?: number])[],
): Promise<void> {
  const { id } = await seller.ask('POST /v1/items', {
    body: {
      sellerId: seller.sellerId,
      card: {
        sport: 'golf',
        brand: 'Upper Deck',
        year: '2001',
        setName: 'Golf',
        player: `Theo ${crypto.randomUUID().slice(0, 8).replaceAll(/\d/g, 'q')}`,
      },
      priceCents: null,
      ships: false,
    },
  });
  for (const [ago, dollars, cost = null] of sales) {
    await world.query(
      `with sold as (
         insert into app.items (seller_id, card_id, sale_state, cost_cents)
         select seller_id, card_id, 'completed', $4 from app.items where id = $1 returning id, seller_id
       )
       insert into app.sales (id, item_id, seller_id, sold_by, channel, state, payment_state, price_cents, sold_at, completed_at)
       select gen_random_uuid(), sold.id, sold.seller_id, $5, 'booth', 'completed', 'none', $2, $3, now() from sold`,
      [
        id,
        dollars * 100,
        daysAgo(ago),
        cost === null ? null : Math.round(Number(cost) * 100),
        seller.id,
      ],
    );
  }
  await seller.ask('DELETE /v1/items/{itemId}', { path: { itemId: id } });
}

/** The week of the drawing: $4,815 with $1,240 and 9 cards of today. */
export const WEEK = [
  [6, 420],
  [5, 380],
  [3, 610, 400],
  [3, 300, 200],
  [2, 760],
  [1, 1_105],
  [0, 400, 250],
  [0, 210, 120],
  [0, 180, 100],
  [0, 140, 90],
  [0, 110, 60],
  [0, 80, 50],
  [0, 60, 20],
  [0, 40, 10],
  [0, 20, 5],
] as const;

/** Booth 214 at a show that is on, with the four cards of the drawing and three offers. */
export async function busyBooth(
  people: People,
  world: World,
  { isOwn = true, ships = false }: { isOwn?: boolean; ships?: boolean } = {},
) {
  const scene = createScene(world, { isOwn });
  const seller = await people.addSeller({
    displayName: 'Dallas Cards',
    table: '214',
    showId: await people.addShow({ name: 'Lakeport Card Show', city: 'Lakeport' }),
  });
  if (ships) await people.allowPayouts(seller); // before that nothing can be sent
  const sell = (name: Known, dollars: number | null, grade: string | null) =>
    scene.sell(seller, name, dollars === null ? null : dollars * 100, grade, { ships });
  const items = {
    young: await sell('young', 88, '10'),
    james: await sell('james', 45, '9'),
    harden: await sell('harden', 240, '10'),
    hachimura: await sell('hachimura', 25, '8'),
  };
  const buyers = {
    sam: await people.addPerson({ displayName: 'Sam Field' }),
    maya: await people.addPerson({ displayName: 'Maya Patel' }),
    jordan: await people.addPerson({ displayName: 'Jordan Lee' }),
  };
  const offers = {
    sam: await scene.offer(buyers.sam, items.young, 80),
    maya: await scene.offer(buyers.maya, items.james, 40),
    jordan: await scene.offer(buyers.jordan, items.harden, 215),
  };
  await scene.endsIn(offers.sam.id, 5);
  await scene.endsIn(offers.maya.id, 12);
  await scene.endsIn(offers.jordan.id, 29);
  return { scene, seller, items, buyers, offers };
}
export type Booth = Awaited<ReturnType<typeof busyBooth>>;

/** What people want, made of these cards. The API has none before enough people have looked for them. */
export async function wantThese(
  page: Page,
  seller: Person,
  wanted: readonly (readonly [itemId: string, wantedBy: number, highBid?: number])[],
): Promise<void> {
  const cards = await Promise.all(
    wanted.map(async ([itemId, wantedBy, highBid]): Promise<Wanted> => {
      const listing: Listing = await seller.ask('GET /v1/listings/{itemId}', { path: { itemId } });
      return {
        wantedBy,
        listing,
        lowestCents: listing.price.cents ?? 0,
        highestBidCents: highBid === undefined ? null : highBid * 100,
      };
    }),
  );
  await page.context().route('**/v1/cards/wanted?*', async (route) => {
    const sport = new URL(route.request().url()).searchParams.get('sport');
    const answer = await route.fetch();
    const some = cards.filter(({ listing }) => listing.card?.sport === sport);
    await route.fulfill({ response: answer, json: { cards: some } });
  });
}

/** Bids that some of these cards can go to. */
export async function bidFor(
  page: Page,
  seller: Person,
  bids: readonly (readonly [itemId: string, dollars: number])[],
): Promise<void> {
  const made = await Promise.all(
    bids.map(async ([itemId, dollars]): Promise<BidForSeller> => {
      const item = await seller.ask('GET /v1/items/{itemId}', { path: { itemId } });
      const { card, slab, serial, visibility, priceCents } = item;
      return {
        id: crypto.randomUUID(),
        cardId: card?.id ?? null,
        sealedProductId: null,
        slab: slab?.grade ? { grader: slab.grader, grade: slab.grade } : null,
        title: card?.player ?? '',
        amountCents: dollars * 100,
        currency: 'USD',
        bidder: null,
        youGetCents: dollars * 96,
        items: [
          {
            id: itemId,
            serial,
            certNumber: slab?.certNumber ?? null,
            visibility,
            priceCents,
            refusal: null,
          },
        ],
      };
    }),
  );
  await page.context().route('**/v1/seller/bids?*', async (route) => {
    const answer = await route.fetch();
    await route.fulfill({
      response: answer,
      json: { bids: made, total: made.length, next: null },
    });
  });
}
