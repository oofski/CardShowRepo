import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import type { FakePayments } from '@app/providers/testing';
import type { Pool } from 'pg';

import type { Client } from './client.ts';

/** What somebody does on their phone. due is when they do it. Gives whether it has worked to the end. */
type Act = (due: number) => Promise<boolean>;

interface Seller {
  id: string;
  seller_id: string;
}
interface Found {
  listings: { id: string; card: { id: string } | null }[];
  next: string | null;
}

const PLAYERS = 'ohtani,wembanyama,judge,mahomes,trout,jordan,brady,bedard,mantle,griffey'.split(
  ',',
);
/** The first ones are typed most often. */
const SEARCHES = [
  ...PLAYERS,
  ...PLAYERS.map((player) => `${player} psa 10`),
  ...'psa 10,topps chrome,prizm silver,topps,bowman chrome auto,wembenyama prizm'.split(','),
  ...'rookie auto /99,panini,2023 topps chrome refractor,refractor'.split(','),
];
const FILTERS =
  ',,,&sort=price_low,&sort=newest,&graded=true,&ships=true,&priced=true&maxPriceCents=20000,&sport=baseball,&minYear=1950&maxYear=1980'.split(
    ',',
  );
const CARD_SEARCHES = 'psa 10,topps,ohtani chrome,judge,panini prizm,wembanyama'.split(',');

/** Numbers from 0 to 1 that are the same in each run. */
export function createRandom(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

/**
 * The visitors and sellers of the shows that are on, in a database of addMarketData(). Each action has its share: they
 * mostly look, and one in seven changes something. It asks for the same things as the app does on these pages.
 *
 * @returns the actions, and what people were told is saved, by table
 */
export async function createPeople(db: Pool, { call }: Client, stripe: FakePayments) {
  const random = createRandom(7);
  /** With a higher slope the first ones come more often. */
  const pick = <T>(list: readonly T[], slope = 1): T => {
    const one = list[Math.floor(random() ** slope * list.length)];
    if (one === undefined) throw new Error('Nothing to pick from');
    return one;
  };
  const rows = async <T extends object>(sql: string, values: unknown[] = []) =>
    (await db.query<T>(sql, values)).rows;

  const isOn =
    'select id from app.shows where starts_at < now() and ends_at > now() and cancelled_at is null';
  const buyers = await rows<{ id: string }>(
    `select id from app.users where handle like 'buyer%' and status = 'active' order by handle limit 5000`,
  );
  const shows = await rows<{ id: string }>(isOn);
  /** The one with the most items first. */
  const sellers = await rows<Seller>(
    `select u.id, a.id as seller_id from app.seller_accounts a join app.users u on u.id = a.owner_user_id
     where u.status = 'active'
     order by (select count(*) from app.listings l where l.seller_id = a.id) desc limit 400`,
  );
  const ownerOf = new Map(sellers.map((seller) => [seller.seller_id, seller.id]));
  /** At a table right now. */
  const forSale = await rows<{ id: string; seller_id: string; card_id: string }>(
    `select i.id, i.seller_id, i.card_id from app.items i
     where i.visibility = 'live' and i.sale_state = 'available' and i.card_id is not null
       and (i.price_cents is null or i.price_cents > 3000) and i.seller_id = any($1)
       and exists (select from app.booths b where b.seller_id = i.seller_id and b.show_id in (${isOn}))
       and not exists (select from app.offers o where o.item_id = i.id)
     order by md5(i.id::text) limit 30000`,
    [[...ownerOf.keys()]],
  );
  let next = 0;
  /** Another one each time, so that nobody is refused because somebody else was faster. */
  const takeItem = () => {
    const item = forSale[(next += 1)];
    if (item === undefined) throw new Error('Everything is sold');
    return { ...item, ownerId: ownerOf.get(item.seller_id) ?? '' };
  };
  let certNumber = 70_000_000; // no other slab has these

  /** People who can pay online. */
  const bidders = await rows<{ id: string; card: string }>(
    `select id, '' as card from app.users where handle like 'bidder%'`,
  );
  await Promise.all(
    bidders.map(async (bidder) => {
      await call(bidder.id, 'POST', '/me/payment-methods');
      const [row] = await rows<{ ref: string }>(
        'select provider_customer_id as ref from app.users where id = $1',
        [bidder.id],
      );
      bidder.card = stripe.addCard(row?.ref ?? '');
    }),
  );

  const saved = {
    offers: new Set<string>(),
    items: new Set<string>(),
    messages: new Set<string>(),
    bids: new Set<string>(),
    sales: new Set<string>(),
  };
  /** Of these, the ones that Stripe charges. */
  const online: string[] = [];

  /** What people have on their screen, and open next. */
  const seen: Found['listings'] = [];
  const look = async (query: string, who?: string, due?: number) => {
    const path = `/listings?${query}&limit=24`;
    const { body } = await call<Found>(who, 'GET', path, undefined, due);
    seen.push(...(body?.listings ?? []));
    if (seen.length > 5_000) seen.splice(0, 1_000);
    return body;
  };
  const isFine = async (...asked: Promise<{ status: number }>[]) =>
    (await Promise.all(asked)).every(({ status }) => status === 200);

  /** A slab that was scanned and priced, and that everybody can see then. */
  async function publishSlab(seller: Seller, more: Record<string, unknown>, due?: number) {
    const cert = { grader: 'PSA', certNumber: String((certNumber += 1)) };
    const { grader, certNumber: code } = cert;
    if (!(await isFine(call(seller.id, 'POST', '/scan/cert', { grader, code }, due)))) return;
    const slab = { ...cert, grade: '9' };
    const added = await call<{ id: string }>(seller.id, 'POST', '/items', {
      slab,
      clientId: randomUUID(),
      ...more,
    });
    if (added.body === undefined) return;
    const { id } = added.body;
    saved.items.add(id);
    if (more['ships'] === true) {
      // As the phone and the worker have made it.
      await db.query(
        `insert into app.item_photos (item_id, kind, status, rendering, original_type)
         values ($1, 'front', 'ready', 1, 'image/jpeg')`,
        [id],
      );
    }
    const change = { itemIds: [id], visibility: 'live' };
    const { body } = await call<{ done: unknown[] }>(seller.id, 'POST', '/items/bulk', change);
    return body?.done.length === 1 ? id : undefined;
  }

  /** The first page, for whoever is signed in. */
  async function openApp(id: string, due: number): Promise<boolean> {
    const start = ['/me', '/deals?tab=pending&limit=1', '/notifications/count', '/follows/ids'];
    const first = [...start, '/settings', '/shows'].map((path) =>
      call(id, 'GET', path, undefined, due),
    );
    return !!(await look(`showId=${pick(shows).id}`, id, due)) && isFine(...first);
  }

  const acts: Record<string, [share: number, act: Act]> = {
    'opens the app': [4, (due) => openApp(pick(buyers).id, due)],
    'opens it as a visitor': [
      4,
      async (due) => {
        const first = ['/settings', '/shows'].map((path) =>
          call(undefined, 'GET', path, undefined, due),
        );
        return !!(await look('', undefined, due)) && isFine(...first);
      },
    ],
    // The whole inventory comes on the phone, and then only every ten minutes.
    'opens it as a seller': [
      1,
      async (due) => {
        const { id, seller_id: sellerId } = pick(sellers);
        if (!(await openApp(id, due))) return false;
        const about = [
          `/seller/booths?sellerId=${sellerId}`,
          `/deals?tab=pending&as=seller&sellerId=${sellerId}&limit=100`,
        ].map((path) => call(id, 'GET', path));
        if (!(await isFine(...about))) return false;
        let after = '';
        for (let page = 0; page < 50; page += 1) {
          const path = `/items?sellerId=${sellerId}&isSold=false&limit=100${after}`;
          const { body } = await call<Pick<Found, 'next'>>(id, 'GET', path);
          if (body === undefined) return false;
          if (body.next === null) break;
          after = `&after=${body.next}`;
        }
        return true;
      },
    ],
    'opens Deals': [
      5,
      (due) => {
        const { id, seller_id: sellerId } = pick(sellers, 2);
        const paths = [
          `/seller/booths?sellerId=${sellerId}`,
          '/bids?tab=open&limit=100',
          '/deals?tab=pending&limit=100',
          '/sales?as=buyer&open=true&limit=100',
          `/sales?as=seller&sellerId=${sellerId}&open=true&limit=100`,
          '/threads?side=buying&limit=100',
          `/threads?side=selling&sellerId=${sellerId}&limit=100`,
        ];
        return isFine(...paths.map((path) => call(id, 'GET', path, undefined, due)));
      },
    ],
    // Each open phone asks every 30 seconds, whatever its owner does.
    'looks for news': [
      51,
      (due) => isFine(call(pick(buyers).id, 'GET', '/notifications/count', undefined, due)),
    ],
    searches: [
      28,
      async (due) => {
        const query = `q=${encodeURIComponent(pick(SEARCHES, 1.3))}${pick(FILTERS)}`;
        const page = await look(query, undefined, due);
        if (page?.next && random() < 0.4) return !!(await look(`${query}&after=${page.next}`));
        return page !== undefined;
      },
    ],
    browses: [
      5,
      async (due) => {
        const sort = pick(['newest', 'recommended', 'price_low']);
        const filter = pick(['', '&sport=baseball', '&rookie=true']);
        return !!(await look(`sort=${sort}${filter}`, undefined, due));
      },
    ],
    'opens a card': [
      20,
      async (due) => {
        const { id, card } = seen.length === 0 ? { ...takeItem(), card: null } : pick(seen);
        const who = random() < 0.5 ? pick(buyers).id : undefined;
        // Whether they have an offer for it already. Only for the first card, but the phone forgets it after 5 minutes.
        const offers = '/deals?tab=pending&as=buyer&limit=100';
        const own = who === undefined ? [] : [call(who, 'GET', offers, undefined, due)];
        const page = await call(who, 'GET', `/listings/${id}`, undefined, due);
        if (!(await isFine(...own))) return false;
        if (page.status === 404) return true; // sold a moment ago
        // What others have paid is only loaded for somebody who wants to see it.
        const isCurious = card !== null && random() < 0.2;
        const more = isCurious ? [call(who, 'GET', `/cards/${card.id}/comps`)] : [];
        return page.status === 200 && isFine(...more);
      },
    ],
    'looks at all copies': [
      2,
      (due) => {
        const path = `/cards/${takeItem().card_id}/market`;
        return isFine(call(undefined, 'GET', path, undefined, due));
      },
    ],
    'goes to a booth': [
      6,
      async (due) => {
        const path = `/shows/${pick(shows).id}/booths`;
        const { body } = await call<{ booths: { id: string }[] }>(
          undefined,
          'GET',
          path,
          undefined,
          due,
        );
        if (body === undefined) return false;
        const { id } = pick(body.booths);
        const booth = call(undefined, 'GET', `/booths/${id}`);
        return !!(await look(`boothId=${id}`)) && isFine(booth);
      },
    ],
    'reads the feed': [2, (due) => isFine(call(undefined, 'GET', '/feed', undefined, due))],
    'looks for a card to add': [
      4,
      (due) => {
        const path = `/cards?q=${encodeURIComponent(pick(CARD_SEARCHES))}`;
        return isFine(call(pick(sellers, 2).id, 'GET', path, undefined, due));
      },
    ],
    'has hundreds of offers': [
      1,
      (due) => isFine(call(sellers[0]?.id, 'GET', '/deals?tab=pending&as=seller', undefined, due)),
    ],
    'makes an offer': [
      5,
      async (due) => {
        const [item, buyer] = [takeItem(), pick(buyers)];
        // A last look at the price and the hold, before the offer goes out.
        if (!(await isFine(call(buyer.id, 'GET', `/listings/${item.id}`, undefined, due)))) {
          return false;
        }
        const terms = { channel: 'booth', amountCents: 2_000, clientId: randomUUID() };
        const path = `/items/${item.id}/offers`;
        const made = await call<{ id: string }>(buyer.id, 'POST', path, terms);
        if (made.body === undefined) return false;
        const { id } = made.body;
        saved.offers.add(id);
        await sleep(500);
        const answer = pick(['accept', 'accept', 'decline', 'counter']);
        const answered = await call<{ id: string }>(
          item.ownerId,
          'POST',
          `/offers/${id}/${answer}`,
          answer === 'counter' ? { amountCents: 2_500, clientId: randomUUID() } : undefined,
        );
        if (answered.body === undefined) return false;
        if (answer === 'counter') saved.offers.add(answered.body.id);
        return isFine(call(buyer.id, 'GET', `/offers/${id}`));
      },
    ],
    'writes to a seller': [
      4,
      async (due) => {
        const [item, buyer] = [takeItem(), pick(buyers)];
        const write = (who: string, path: string, body: Record<string, unknown>, at?: number) =>
          call<{ thread: { id: string }; message: { id: string }; id: string }>(
            who,
            'POST',
            path,
            { ...body, clientId: randomUUID() },
            at,
          );
        const text = { itemId: item.id, body: 'Is this still there? I am at the show.' };
        const { body } = await write(buyer.id, '/threads', text, due);
        if (body === undefined) return false;
        saved.messages.add(body.message.id);
        const path = `/threads/${body.thread.id}/messages`;
        const all = `/threads?side=selling&sellerId=${item.seller_id}`;
        if (!(await isFine(...[all, path].map((one) => call(item.ownerId, 'GET', one))))) {
          return false;
        }
        const answered = await write(item.ownerId, path, { body: 'Yes, table 12.' });
        if (answered.body === undefined) return false;
        saved.messages.add(answered.body.id);
        return true;
      },
    ],
    'scans a slab': [
      4,
      async (due) => {
        const terms = { cardId: takeItem().card_id, priceCents: 5_000, ships: false };
        return !!(await publishSlab(pick(sellers, 2), terms, due));
      },
    ],
    'sells at the table': [
      2,
      async (due) => {
        const { id, ownerId } = takeItem();
        const sale = { priceCents: 3_000, clientId: randomUUID(), showId: null };
        const path = `/items/${id}/mark-sold`;
        const { body } = await call<{ id: string }>(ownerId, 'POST', path, sale, due);
        if (body !== undefined) saved.sales.add(body.id);
        return body !== undefined;
      },
    ],
    'sells to a bid': [
      2,
      async (due) => {
        const [bidder, seller, cardId] = [pick(bidders), pick(sellers, 2), takeItem().card_id];
        const slab = { grader: 'PSA', grade: '9' };
        const amountCents = 1_000 + Math.floor(random() * 500);
        const terms = { isAnonymous: false, paymentMethodId: bidder.card, clientId: randomUUID() };
        const bid = await call<{ id: string }>(
          bidder.id,
          'POST',
          '/bids',
          { cardId, slab, amountCents, ...terms },
          due,
        );
        if (bid.body === undefined) return false;
        saved.bids.add(bid.body.id);
        // The price is far above the bid, or a bid would be refused.
        const itemId = await publishSlab(seller, { cardId, priceCents: 50_000, ships: true });
        if (itemId === undefined) return false;
        const accepted = await call<{ sale: { id: string } }>(
          seller.id,
          'POST',
          `/bids/${bid.body.id}/accept`,
          { itemId },
        );
        if (accepted.body === undefined) return false;
        saved.sales.add(accepted.body.sale.id);
        online.push(accepted.body.sale.id);
        return true;
      },
    ],
  };
  return { acts, saved, online };
}
