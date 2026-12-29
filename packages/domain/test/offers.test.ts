import { describe, expect, it } from 'vitest';

import {
  DEAL_SIDES,
  mayAnswer,
  OFFER_STATES,
  offerAfter,
  type OfferEvent,
  SALE_STATES,
  type SaleEvent,
  saleStateAfter,
} from '../src/index.ts';

describe('an offer', () => {
  const events = OFFER_STATES.filter((state): state is OfferEvent => state !== 'open');

  it('can only change while it is open', () => {
    for (const state of OFFER_STATES) {
      for (const event of events) {
        expect(offerAfter(state, event)).toBe(state === 'open' ? event : undefined);
      }
    }
  });

  it('is answered by the other side, and withdrawn by the one who made it', () => {
    for (const madeBy of DEAL_SIDES) {
      const other = madeBy === 'buyer' ? 'seller' : 'buyer';
      for (const event of ['accepted', 'countered', 'declined'] as const) {
        expect([mayAnswer(event, madeBy, madeBy), mayAnswer(event, madeBy, other)]).toEqual([
          false,
          true,
        ]);
      }
      expect(mayAnswer('withdrawn', madeBy, madeBy)).toBe(true);
      expect(mayAnswer('withdrawn', madeBy, other)).toBe(false);
    }
  });
});

describe('an item that is for sale', () => {
  const steps = [
    ['offer_accepted', 'available', 'reserved'],
    ['hold_ended', 'reserved', 'available'],
    ['sold_at_booth', 'available', 'completed'],
    ['sold_at_booth', 'reserved', 'completed'],
    // Of a card that was only shown, also when the two needed longer than it was held.
    ['handed_over', 'reserved', 'completed'],
    ['handed_over', 'available', 'completed'],
  ] as const;
  const events: SaleEvent[] = ['offer_accepted', 'hold_ended', 'sold_at_booth', 'handed_over'];

  it('takes these steps and no others', () => {
    for (const event of events) {
      for (const from of SALE_STATES) {
        const step = steps.find((one) => one[0] === event && one[1] === from);
        expect(saleStateAfter(from, event), `${event} from ${from}`).toBe(step?.[2]);
      }
    }
  });
});
