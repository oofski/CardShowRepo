import { expect, test } from 'vitest';

import type { Offer, Sale } from '../src/api/schema.ts';
import { amountOfOffer, amountOfSale } from '../src/screens/deals/amounts.ts';
import { stepsOfOffer, stepsOfSale } from '../src/screens/deals/deal-steps.ts';

// Only what the steps and the amounts look at.
const offer = (change: Partial<Offer> = {}) =>
  ({
    you: 'buyer',
    channel: 'booth',
    status: 'open',
    inCollection: false,
    amountCents: 38_000,
    shippingCents: 0,
    hold: null,
    sale: null,
    ...change,
  }) as Offer;
const sale = (change: Partial<Sale> = {}) =>
  ({
    you: 'buyer',
    channel: 'online',
    state: 'sold',
    offerId: 'o',
    priceCents: 38_000,
    chargedCents: 38_500,
    ...change,
  }) as Sale;
const hold = (isActive: boolean, endedBecause: 'sold' | 'expired' | null = null) => ({
  id: 'h',
  isActive,
  expiresAt: null,
  endedBecause,
});
const saleIn = (state: Sale['state']): Offer['sale'] => ({
  id: 's',
  state,
  paymentState: 'paid',
  payBy: null,
  problem: null,
});
/** Such as 2 of 3: Accepted. */
const say = (way: ReturnType<typeof stepsOfOffer>) =>
  way && `${way.done} of ${way.steps.length}: ${way.steps[way.done - 1]}`;

test('an offer at a table has three steps', () => {
  expect(stepsOfOffer(offer())?.steps).toEqual(['Sent', 'Accepted', 'Sold at the booth']);
  expect(say(stepsOfOffer(offer()))).toBe('1 of 3: Sent');
  const held = offer({ status: 'accepted', hold: hold(true) });
  expect(say(stepsOfOffer(held))).toBe('2 of 3: Accepted');
  const sold = offer({ status: 'accepted', hold: hold(false, 'sold'), sale: saleIn('completed') });
  expect(say(stepsOfOffer(sold))).toBe('3 of 3: Sold at the booth');
});

test('a card that is only shown is not sold at a table', () => {
  const shown = { inCollection: true, status: 'accepted' } as const;
  expect(say(stepsOfOffer(offer({ ...shown, hold: hold(true) })))).toBe('2 of 3: Accepted');
  expect(say(stepsOfOffer(offer({ ...shown, hold: hold(false, 'sold') })))).toBe('3 of 3: Done');
});

test('what came to nothing has no step, and neither has what can only end', () => {
  for (const status of ['countered', 'declined', 'withdrawn', 'expired'] as const) {
    expect(stepsOfOffer(offer({ status }))).toBeUndefined();
  }
  const over = { status: 'accepted', hold: hold(false, 'expired') } as const;
  expect(stepsOfOffer(offer(over))).toBeUndefined();
  for (const state of ['cancelled', 'refunded'] as const) {
    expect(stepsOfSale(sale({ state }))).toBeUndefined();
    expect(stepsOfOffer(offer({ channel: 'online', sale: saleIn(state) }))).toBeUndefined();
  }
  // Nobody can pay online any more, so there is no word about it.
  expect(stepsOfOffer(offer({ channel: 'online' }), true)).toBeUndefined();
  expect(say(stepsOfOffer(offer(), true))).toBe('1 of 3: Sent');
  // Something that this app does not know yet.
  expect(stepsOfSale(sale({ state: 'something_new' as Sale['state'] }))).toBeUndefined();
});

test.each([
  ['reserved', '2 of 5: Accepted'],
  ['sold', '3 of 5: Paid'],
  ['shipped', '4 of 5: Shipped'],
  ['delivered', '4 of 5: Shipped'],
  ['disputed', '4 of 5: Shipped'],
  ['completed', '5 of 5: Complete'],
] as const)('online the offer and its sale say the same: %s', (state, words) => {
  const accepted = offer({ channel: 'online', status: 'accepted', sale: saleIn(state) });
  expect(say(stepsOfOffer(accepted))).toBe(words);
  expect(say(stepsOfSale(sale({ state })))).toBe(words);
});

test('a sale at a table had an offer, or only the last step', () => {
  const booth = { channel: 'booth', state: 'completed' } as const;
  expect(say(stepsOfSale(sale(booth)))).toBe('3 of 3: Sold at the booth');
  // The seller has typed it in. Nobody has sent or accepted anything.
  expect(say(stepsOfSale(sale({ ...booth, you: 'seller', offerId: null })))).toBe(
    '1 of 1: Sold at the booth',
  );
});

test('whoever offers online and then pays at the table has bought it at the table', () => {
  // The API says it with the payment of the sale. The offer itself stays one that was made online.
  const atTheTable = { ...saleIn('completed'), paymentState: 'none' } as Offer['sale'];
  const paid = { channel: 'online', shippingCents: 500, status: 'accepted' } as const;
  for (const you of ['buyer', 'seller'] as const) {
    const bought = offer({ ...paid, you, sale: atTheTable });
    expect(stepsOfOffer(bought)?.steps).toEqual(['Sent', 'Accepted', 'Sold at the booth']);
    expect(say(stepsOfOffer(bought))).toBe('3 of 3: Sold at the booth');
    expect(say(stepsOfSale(sale({ you, channel: 'booth', state: 'completed' })))).toBe(
      '3 of 3: Sold at the booth',
    );
    // They can have agreed on something else there, and nothing of it went through a bank.
    expect(amountOfOffer(bought)).toBe('Offer · $380');
  }
});

test('says the amount of the offer, and once it is bought what was paid', () => {
  expect(amountOfOffer(offer())).toBe('Offer · $380');
  // Who pays for shipping is in the sentence, and it is no price yet.
  const online = { channel: 'online', shippingCents: 500 } as const;
  expect(amountOfOffer(offer(online))).toBe('Offer · $380');
  const bought = { ...online, status: 'accepted', sale: saleIn('sold') } as const;
  expect(amountOfOffer(offer(bought))).toBe('Purchase · $385');
  expect(amountOfOffer(offer({ ...bought, you: 'seller' }))).toBe('Sale · $380');
  // At the table they can have agreed on less, and an offer does not know that.
  const sold = { status: 'accepted', sale: saleIn('completed') } as const;
  expect(amountOfOffer(offer(sold))).toBe('Offer · $380');
  // A buyer compares it with their bank.
  expect(amountOfSale(sale())).toBe('Purchase · $385');
  expect(amountOfSale(sale({ you: 'seller' }))).toBe('Sale · $380');
});
