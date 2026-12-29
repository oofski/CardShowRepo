import { randomUUID } from 'node:crypto';

import type { Person, TestApi } from '../apps/api/test/test-api.ts';
import { type MarketTools, SECRET, type Shop, type Somebody } from './market-tools.ts';
import type { QuickWorker } from './quick-worker.ts';
import type { TestClock } from './test-clock.ts';

const TROUT = {
  sport: 'baseball',
  brand: 'Topps',
  year: '2011',
  setName: 'Update',
  cardNumber: 'US175',
  player: 'Mike Trout',
};
const OHTANI = { ...TROUT, year: '2018', cardNumber: 'US1', player: 'Shohei Ohtani' };
const ICHIRO = {
  sport: 'baseball',
  brand: 'Topps',
  year: '2001',
  setName: 'Traded',
  cardNumber: 'T99',
  player: 'Ichiro Suzuki',
};
const BOX = {
  upc: '887521124350',
  sport: 'baseball',
  brand: 'Topps',
  year: '2024',
  name: 'Chrome',
  boxType: 'blaster',
};
export const psa = (grade: string) => ({ slab: { grader: 'PSA', grade } });

export interface Market {
  cardIds: string[];
  boxId: string;
  showId: string;
  boothId: string;
  /** Has everything that is bid on, and has never accepted a bid. */
  watcher: Shop;
  staff: Person;
  admin: Person;
  bystander: Person;
  /** Has accepted one of two bids of the same person. */
  shopOfOneBid: Shop;
  /** Whose bid that was. */
  bidder: Somebody;
}

/**
 * A market with all that can happen to a bid or a sale, all of it through the routes: sales from offers and from
 * bids, with a name and without, one that gets a name and one that loses it, disputes, ratings, and open bids of
 * which some are changed, taken back, accepted or of someone who is suspended in the middle of the hour. One item is
 * on hold for a bidder whose card was declined.
 */
export async function fillMarket(
  api: TestApi,
  clock: TestClock,
  worker: QuickWorker,
  tools: MarketTools,
): Promise<Market> {
  const { must, addShop, addBuyer, addPerson, addCopy, mustBid, settle } = tools;
  const [s0, s1, s2, s3, s4, s5] = await Promise.all([
    addShop(),
    addShop(),
    addShop(),
    addShop(),
    addShop(),
    addShop(),
  ]);
  const watcher = await addShop();
  const staff = await addPerson(true);
  await api.addStaff(watcher.sellerId, staff); // the way of an invite has its own tests
  const admin = await tools.addAdmin();
  const [h0, h1, h2, h3, h4, h5] = await Promise.all([
    addBuyer(),
    addBuyer(),
    addBuyer(),
    addBuyer(),
    addBuyer(),
    addBuyer(),
  ]);
  const [k0, k1] = await Promise.all([addBuyer(true), addBuyer(true)]);
  const [bystander, poor] = [await addPerson(true), await addBuyer(false, 'declined')];
  await settle();

  const ten = { grade: '10' };
  const { cardId: troutId, itemId: firstTen } = await addCopy(s0, { card: TROUT }, ten);
  const { cardId: ohtaniId, itemId: firstNine } = await addCopy(
    s1,
    { card: OHTANI },
    { grade: '9' },
  );
  const { boxId, itemId: firstBox } = await addCopy(s0, { sealedProduct: BOX });
  const trout = { cardId: troutId };
  const ohtani = { cardId: ohtaniId };
  const box = { sealedProductId: boxId };
  const tenOf = async (shop: Shop) => (await addCopy(shop, trout, ten)).itemId;
  const tens = {
    s1: await tenOf(s1),
    s2: await tenOf(s2),
    s3: await tenOf(s3),
    s4: await tenOf(s4),
    s5: await tenOf(s5),
  };
  // What is left at the end: for sale, not yet, without a price, and private.
  const forSale = await tenOf(s0);
  await tenOf(s1);
  await tenOf(s2);
  await addCopy(s2, trout, { visibility: 'teaser' });
  await addCopy(s2, ohtani, { grade: '9', visibility: 'private' });
  const kept = [
    await addCopy(watcher, trout, { ...ten, visibility: 'private' }),
    await addCopy(watcher, ohtani, { grade: '9', visibility: 'next_show' }),
  ];
  // Everybody sees these two in the collection of their owner, also the one that nobody can buy.
  for (const { itemId } of kept) {
    const { version } = await must<{ version: number }>(watcher.owner, 'GET', `/items/${itemId}`);
    await must(watcher.owner, 'PATCH', `/items/${itemId}`, { version, inCollection: true });
  }
  await must(watcher.owner, 'POST', '/me/collection/show');
  await addCopy(watcher, box, { priceCents: null });

  const date = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const { id: showId } = await must<{ id: string }>(admin, 'POST', '/shows', {
    name: 'Card Show',
    venue: 'Hall',
    city: 'Dallas',
    region: 'TX',
    timeZone: 'America/Chicago',
    days: [{ date, opens: '09:00', closes: '17:00' }],
  });
  const table = { tableNumber: '214', dates: [date] };
  const { owner } = watcher;
  const booth = await must<{ id: string }>(owner, 'POST', `/shows/${showId}/booths`, table);

  /** From the moment when the seller has said yes, until the buyer has the card. */
  const finish = async (shop: Shop, buyer: Somebody, offerId: string): Promise<string> => {
    await settle();
    const { sale } = await must<{ sale: { id: string } }>(buyer, 'GET', `/offers/${offerId}`);
    const parcel = { carrier: 'ups', trackingNumber: '1Z5R89390357567127' };
    await must(shop.owner, 'POST', `/sales/${sale.id}/shipment`, parcel);
    await must(buyer, 'POST', `/sales/${sale.id}/received`);
    return sale.id;
  };
  const buy = async (buyer: Somebody, shop: Shop, itemId: string) => {
    const terms = { channel: 'online', amountCents: 40_000, paymentMethodId: buyer.cardRef };
    const offer = await must<{ id: string }>(buyer, 'POST', `/items/${itemId}/offers`, terms);
    await must(shop.owner, 'POST', `/offers/${offer.id}/accept`);
    return finish(shop, buyer, offer.id);
  };
  /** The seller finds the bid in their own list, so the hour has to be full. */
  const accept = async (shop: Shop, buyer: Somebody, cents: number, itemId: string) => {
    const path = `/seller/bids?itemId=${itemId}`;
    const { bids } = await must<{ bids: { id: string; amountCents: number }[] }>(
      shop.owner,
      'GET',
      path,
    );
    const bidId = bids.find(({ amountCents }) => amountCents === cents)?.id ?? '';
    const offer = await must<{ id: string }>(shop.owner, 'POST', `/bids/${bidId}/accept`, {
      itemId,
    });
    return finish(shop, buyer, offer.id);
  };
  const add = (who: Somebody, product: Record<string, unknown>, amountCents: number) =>
    mustBid(who, { ...product, amountCents, isAnonymous: who !== k0 && who !== k1 });

  const [bidOnTen, bidOnNine] = [
    { ...trout, ...psa('10') },
    { ...ohtani, ...psa('9') },
  ];
  await add(h1, bidOnTen, 41_000);
  await add(k0, bidOnTen, 42_000);
  await mustBid(h2, { ...bidOnTen, amountCents: 43_000, isAnonymous: false }); // hides later
  await add(h0, box, 20_000);
  await clock.goTo(90);
  const sales = {
    fromOffer: await buy(h0, s0, firstTen),
    fromBid: await accept(s1, h1, 41_000, tens.s1),
    withName: await accept(s2, k0, 42_000, tens.s2),
    getsName: await buy(k1, s3, tens.s3),
    losesName: await accept(s4, h2, 43_000, tens.s4),
    disputed: await buy(h3, s5, tens.s5),
    ofBox: await accept(s0, h0, 20_000, firstBox),
    refunded: await buy(h1, s1, firstNine),
  };
  for (const [buyer, shop, saleId, decision] of [
    [h3, s5, sales.disputed, 'complete'],
    [h1, s1, sales.refunded, 'refund'],
  ] as const) {
    await api.database.query(
      `insert into app.dispute_evidence (id, sale_id, user_id, side, status)
       values ($1, $2, $3, 'buyer', 'ready')`,
      [randomUUID(), saleId, buyer.id],
    );
    const report = { reason: 'fake', note: SECRET };
    const path = `/sales/${saleId}/dispute`;
    const { dispute } = await must<{ dispute: { id: string } }>(buyer, 'POST', path, report);
    const answer = { answer: 'contest', note: SECRET };
    await must(shop.owner, 'POST', `/disputes/${dispute.id}/answer`, answer);
    const decided = { decision, note: SECRET };
    await must(admin, 'POST', `/admin/disputes/${dispute.id}/decision`, decided);
  }
  await clock.goTo(49 * 60 + 30); // the 48 hours after the parcel
  await worker.run('sales.advance', {});
  await settle();
  await must(k1, 'PATCH', `/sales/${sales.getsName}`, { isAnonymous: false });
  await must(h2, 'PATCH', `/sales/${sales.losesName}`, { isAnonymous: true });
  for (const [buyer, shop, saleId] of [
    [h0, s0, sales.fromOffer],
    [h1, s1, sales.fromBid],
    [k1, s3, sales.getsName],
  ] as const) {
    await must(buyer, 'POST', `/sales/${saleId}/rating`, { stars: 5, comment: 'A good seller' });
    await must(shop.owner, 'POST', `/sales/${saleId}/rating`, { stars: 4, comment: 'Paid fast' });
  }

  // More bids than the page shows, some of them the same.
  for (const [who, cents] of [
    [h0, 30_000],
    [h1, 31_000],
    [k0, 31_000],
    [h3, 32_000],
    [h4, 20_000],
    [h5, 31_000],
    [k1, 25_000],
  ] as const) {
    await add(who, bidOnTen, cents);
  }
  const held = await addCopy(s3, { card: ICHIRO }, ten);
  const { cardId: ichiroId, itemId } = held;
  const unpaid = await add(poor, { cardId: ichiroId, ...psa('10') }, 5_000);
  const takenBack = await add(h0, bidOnNine, 15_000);
  await add(h3, bidOnNine, 15_000);
  const changed = await add(h1, box, 9_000);
  await add(k0, box, 8_000);
  await clock.goTo(90);
  await worker.run('bids.tell', {});
  await must(h0, 'POST', `/bids/${takenBack}/withdraw`);
  await mustBid(h1, { ...box, amountCents: 9_500, isAnonymous: true, replacesBidId: changed });
  await add(h4, box, 12_000);
  await accept(s2, h3, 32_000, await tenOf(s2));
  await must(s3.owner, 'POST', `/bids/${unpaid}/accept`, { itemId });
  await must(admin, 'PATCH', `/admin/users/${h5.handle}`, {
    status: 'suspended',
    reason: 'scam',
    note: SECRET,
  });
  // What nobody else may read, or only the one whom it is for.
  await must(h4, 'POST', '/threads', { itemId: forSale, body: SECRET });
  await must(h4, 'POST', '/reports', { itemId: forSale, reason: 'other', note: SECRET });
  await must(h4, 'POST', '/wants', { card: { ...TROUT, setName: SECRET } });
  await settle();
  const people = { watcher, staff, admin, bystander, shopOfOneBid: s2, bidder: h3 };
  return { cardIds: [troutId, ohtaniId, ichiroId], boxId, showId, boothId: booth.id, ...people };
}
