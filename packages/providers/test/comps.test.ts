import { businessConfig } from '@app/config';
import { type CardIdentity, SOLD_SITES } from '@app/domain';
import { expect, it } from 'vitest';

import { compsWords, ebay, fanaticsCollect } from '../src/index.ts';

const CARD: CardIdentity = {
  sport: 'basketball',
  brand: 'Panini',
  year: '2023-24',
  setName: 'Prizm',
  insertName: '',
  cardNumber: '136',
  variation: '',
  parallel: 'Silver',
  player: 'Victor Wembanyama',
};
const PSA_10 = { grader: 'PSA', grade: '10' } as const;

it.each([
  ['a slab', {}, PSA_10, '2023-24 Panini Prizm Victor Wembanyama 136 Silver PSA 10'],
  ['a card without a slab', {}, null, '2023-24 Panini Prizm Victor Wembanyama 136 Silver'],
  [
    'a number that is also the grade',
    { cardNumber: '10' },
    PSA_10,
    '2023-24 Panini Prizm Victor Wembanyama 10 Silver PSA 10',
  ],
  [
    'a word that stands there twice',
    { brand: 'Topps', setName: 'topps', year: '2024', parallel: '' },
    null,
    '2024 Topps Victor Wembanyama 136',
  ],
  [
    'signs that mean something in a search',
    { player: '"Kid" (RC), O\'Neal* + @home', cardNumber: '-5', variation: '- –Silver' },
    { grader: 'PSA', grade: '9 OC' } as const,
    "2023-24 Panini Prizm Kid RC O'Neal home 5 Silver PSA 9 OC",
  ],
])('looks for the words of %s', (_, card, slab, words) => {
  expect(compsWords({ card: { ...CARD, ...card }, slab })).toBe(words);
});

it('never lets a name change what the link does', () => {
  const player = 'A & B #1 50% "x" &LH_Sold=0 https://evil.example/?a=b -not \\ / é';
  const url = new URL(ebay.linkFor({ card: { ...CARD, player }, slab: PSA_10 }).url);
  expect([url.origin, url.pathname, url.hash]).toEqual(['https://www.ebay.com', '/sch/i.html', '']);
  expect([...url.searchParams]).toEqual([
    [
      '_nkw',
      String.raw`2023-24 Panini Prizm A & B #1 50% x &LH_Sold=0 https://evil.example/?a=b not \ / é 136 Silver PSA 10`,
    ],
    ['LH_Sold', '1'],
    ['LH_Complete', '1'],
  ]);
});

it('only opens the first page of a site whose search we do not know', () => {
  expect(fanaticsCollect.linkFor({ card: CARD, slab: null })).toEqual({
    url: 'https://sales-history.fanaticscollect.com/',
    hasSearch: false,
  });
});

// The app cannot read the setting. Whoever takes a site out there also takes it out of SOLD_SITES.
it('has the same sites in the app as in the setting', () => {
  expect(SOLD_SITES.map(({ id }) => id)).toEqual(businessConfig.comps.sites);
});
