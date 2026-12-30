import type { Visibility } from '@app/domain';

import type { TermsInput } from '../items.ts';
import type { ProductInput } from '../products.ts';

/** One card or box of the example shop. */
interface Example extends Pick<ProductInput, 'card' | 'sealedProduct' | 'slab'>, TermsInput {
  /** In the folder "pictures": <name>-large.webp and <name>-thumbnail.webp. */
  picture: string;
  visibility: Visibility;
}

/** Without a number: it is covered in the pictures (D52). */
export const psa = (grade: string) => ({ grader: 'PSA', grade }) as const;

/**
 * What a test shop has, in all the states that an item can have (D73). An inventory shows them in this order. What some of
 * them have cost is made up, so that there is a profit to look at.
 */
export const EXAMPLES: readonly Example[] = [
  {
    picture: 'mantle',
    card: {
      sport: 'baseball',
      brand: 'Topps',
      year: '1952',
      setName: 'Topps',
      cardNumber: '311',
      player: 'Mickey Mantle',
    },
    slab: psa('2'),
    priceCents: null, // Ask me
    visibility: 'live',
  },
  {
    picture: 'young',
    card: {
      sport: 'football',
      brand: 'Donruss',
      year: '2023',
      setName: 'Optic Preview',
      cardNumber: '311',
      parallel: 'Pink',
      player: 'Bryce Young',
    },
    slab: psa('10'),
    priceCents: 6_500,
    costCents: 3_800,
    visibility: 'live',
  },
  {
    picture: 'harden',
    card: {
      sport: 'basketball',
      brand: 'Topps',
      year: '2025',
      setName: 'Holiday',
      cardNumber: 'SSV-AE',
      variation: 'Holiday Variation SSP',
      player: 'James Harden',
    },
    slab: psa('10'),
    priceCents: 24_000,
    costCents: 15_000,
    visibility: 'live',
  },
  {
    picture: 'james',
    card: {
      sport: 'basketball',
      brand: 'Topps',
      year: '2025',
      setName: 'Living',
      cardNumber: '1',
      variation: 'Background Variation',
      player: 'LeBron James',
    },
    slab: psa('9'),
    priceCents: 8_000,
    visibility: 'teaser',
  },
  {
    picture: 'hachimura',
    card: {
      sport: 'basketball',
      brand: 'Topps',
      year: '2025',
      setName: 'Cosmic Chrome',
      cardNumber: '77',
      parallel: 'Nucleus',
      player: 'Rui Hachimura',
    },
    slab: psa('8'),
    priceCents: 3_000,
    visibility: 'live',
  },
  {
    picture: 'morrell',
    card: {
      sport: 'baseball',
      brand: 'Allen & Ginter',
      year: '1888',
      setName: "World's Champions",
      player: 'John Morrell',
    },
    priceCents: 45_000,
    visibility: 'live',
  },
  {
    picture: 'arkenberg',
    card: {
      sport: 'hockey',
      brand: 'Cold Front',
      year: '2026',
      setName: 'Cold Front',
      cardNumber: '35',
      player: 'Nils Arkenberg',
    },
    priceCents: 1_200,
    visibility: 'next_show',
  },
  {
    picture: 'tamarack',
    card: {
      sport: 'baseball',
      brand: 'First Light',
      year: '2026',
      setName: 'First Light',
      player: 'Tamarack',
    },
    priceCents: 900,
    visibility: 'private',
  },
  {
    picture: 'box',
    sealedProduct: {
      sport: 'baseball',
      brand: 'First Light',
      year: '2026',
      name: 'First Light',
      boxType: 'hobby_box',
    },
    priceCents: 11_000,
    costCents: 7_500,
    visibility: 'live',
  },
];
