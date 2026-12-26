import { describe, expect, it } from 'vitest';

import {
  type ListingFacts,
  listingDenial,
  publicationsLeft,
  SALE_STATES,
  VISIBILITIES,
  visibilityDenial,
} from '../src/index.ts';

const READY: ListingFacts = {
  saleState: 'available',
  isRemoved: false,
  isIdentified: true,
  ships: true,
  hasFrontPhoto: true,
  sellerLevel: 2,
  paymentsOn: true,
};

describe('changing the visibility of an item (LIST-3)', () => {
  it.each(VISIBILITIES)('can go to %s while the item is available', (to) => {
    expect(visibilityDenial(READY, to)).toBeUndefined();
  });

  it.each(SALE_STATES.filter((state) => state !== 'available'))(
    'is refused for every visibility once the item is %s',
    (saleState) => {
      for (const to of VISIBILITIES) {
        expect(visibilityDenial({ ...READY, saleState }, to)).toBe('not_available');
      }
    },
  );
});

describe('what an item needs for its visibility', () => {
  const UNREADY: ListingFacts = {
    saleState: 'available',
    isRemoved: false,
    isIdentified: false,
    ships: true,
    hasFrontPhoto: false,
    sellerLevel: 1,
    paymentsOn: false,
  };

  it('is nothing while it is private', () => {
    expect(listingDenial(UNREADY, 'private')).toBeUndefined();
  });

  it.each(['teaser', 'next_show', 'live'] as const)('is a known card or box for %s', (to) => {
    expect(listingDenial({ ...READY, isIdentified: false }, to)).toBe('not_identified');
  });

  it.each(['teaser', 'next_show', 'live'] as const)('is a yes of an admin for %s', (to) => {
    const removed = { ...READY, isRemoved: true };
    expect([listingDenial(removed, to), listingDenial(removed, 'private')]).toEqual([
      'removed',
      undefined,
    ]);
  });

  it('is a photo to sell online (LIST-5)', () => {
    expect(listingDenial({ ...READY, hasFrontPhoto: false }, 'live')).toBe('photo_required');
  });

  it.each([0, 1] as const)(
    'is a checked seller to sell online (TRUST-2), not level %i',
    (level) => {
      expect(listingDenial({ ...READY, sellerLevel: level }, 'live')).toBe('payouts_required');
    },
  );

  it('is that people can pay online, before anything that the seller could do about it', () => {
    expect(listingDenial({ ...UNREADY, isIdentified: true }, 'live')).toBe('payments_off');
    expect(listingDenial(UNREADY, 'live')).toBe('not_identified');
  });

  it.each([
    ['sold at the booth only', { ships: false }, 'live'],
    ['a teaser', {}, 'teaser'],
    ['kept for the next show', {}, 'next_show'],
  ] as const)('is none of those for an item that is %s', (_, change, to) => {
    const item = { ...UNREADY, isIdentified: true, ...change };
    expect(listingDenial(item, to)).toBeUndefined();
  });
});

describe('the number of items that a seller can still publish', () => {
  it.each([
    [50, 0, 50],
    [50, 49, 1],
    [50, 50, 0],
    [50, 80, 0], // went back to a smaller plan
    [null, 1_000_000, Infinity],
  ])('with a limit of %s and %i published is %d', (limit, published, left) => {
    expect(publicationsLeft(limit, published)).toBe(left);
  });
});
