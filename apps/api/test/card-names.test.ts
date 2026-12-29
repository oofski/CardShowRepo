import { expect, it } from 'vitest';

import { describeCard, nameCard } from '../src/catalog.ts';

const card = {
  year: '2024',
  brand: 'Topps',
  setName: 'Chrome',
  insertName: '',
  cardNumber: '1',
  player: 'Shohei Ohtani',
  variation: '',
  parallel: '',
};
const slab = { grader: 'PSA', grade: '10' };

it.each([
  ['a plain card', {}, {}, '2024 Topps Chrome Shohei Ohtani #1'],
  ['with a grade', {}, slab, '2024 Topps Chrome Shohei Ohtani #1, PSA 10'],
  [
    'with all that a card can have',
    { parallel: 'Gold Refractor', isRookie: true },
    { ...slab, serial: '22/50' },
    '2024 Topps Chrome Shohei Ohtani Gold Refractor RC #1 22/50, PSA 10',
  ],
  [
    'an insert with a variation',
    { insertName: 'Future Stars', variation: 'Image Variation', parallel: 'Gold' },
    {},
    '2024 Topps Chrome Shohei Ohtani Future Stars Image Variation Gold #1',
  ],
  ['without a number', { cardNumber: '' }, slab, '2024 Topps Chrome Shohei Ohtani, PSA 10'],
  ['no rookie', { isRookie: false }, {}, '2024 Topps Chrome Shohei Ohtani #1'],
  ['nobody knows', { isRookie: null }, {}, '2024 Topps Chrome Shohei Ohtani #1'],
  // Some sets are only called like their brand, and every list of the app says that once.
  ['a set like its brand', { setName: 'Topps' }, {}, '2024 Topps Shohei Ohtani #1'],
  [
    'a slab without a grade',
    {},
    { grader: 'PSA', grade: null },
    '2024 Topps Chrome Shohei Ohtani #1, PSA',
  ],
] as const)('a name that people read: %s', (_what, change, copy, name) => {
  expect(nameCard({ ...card, ...change }, copy)).toBe(name);
});

it('still says which card it is for a comparison, in the words that are stored since the first offers', () => {
  expect(describeCard(card)).toBe('2024 Topps Chrome #1 Shohei Ohtani (base)');
  const kinds = { insertName: 'Future Stars', variation: 'SSP', parallel: 'Gold' };
  expect(describeCard({ ...card, ...kinds })).toBe(
    '2024 Topps Chrome #1 Shohei Ohtani (Future Stars, SSP, Gold)',
  );
});
