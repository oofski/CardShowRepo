import { businessConfig } from '@app/config';
import type { WantCopy } from '@app/domain';

import type { ProductInput } from '../products.ts';
import { EXAMPLES, psa } from './examples.ts';

/**
 * Who else is in the test world (D80): shops at the same show, and people who only look and buy. All of them are made up.
 * Nobody can be one of them, because the door lets an admin in only as one of their own two.
 */

/** Ids that no other person has: those of real people and of test people are drawn, and never begin like this. */
const idOf = (kind: 1 | 2, number: number) =>
  `7e570000-0000-4000-800${kind}-${String(number).padStart(12, '0')}`;

/** What a card of a neighbor is there for. Each has one task at most, so that none of them gets in the way of another one. */
type Task =
  /** The test buyer watches it. `was`: the price when they began to, if it has another one by now. */
  | { watched: true; was?: number }
  /** Whoever has it makes a counteroffer to the test buyer, */
  | { deal: 'countered' }
  /** or has not answered their offer yet, */
  | { deal: 'offered' }
  /** or holds it for them. While it is on hold nobody else can have it. */
  | { deal: 'held' };

export type Deal = Extract<Task, { deal: string }>['deal'];

export interface Stock extends Pick<ProductInput, 'card' | 'sealedProduct' | 'slab' | 'serial'> {
  /** Its name in this shop. Never change one: the id of the item is made from it. */
  key: string;
  /** In the folder "pictures". Without one when it would show another grade than the card has, or no holder around it. */
  picture?: string | undefined;
  priceCents: number;
  task?: Task;
  /** So many people of the crowd watch it. */
  watchers?: number;
}
type More = Omit<Stock, 'key' | 'priceCents' | 'card' | 'sealedProduct'>;

/** The same card or box as in the example shop. */
function like(picture: string, priceCents: number, { slab, ...more }: More = {}): Stock {
  const example = EXAMPLES.find((one) => one.picture === picture);
  if (example === undefined) throw new Error(`There is no example ${picture}`);
  const { card, sealedProduct } = example;
  if (slab === undefined) {
    return { key: picture, picture, card, sealedProduct, slab: example.slab, priceCents, ...more };
  }
  // Everybody can read the grade on the photo of a slab, or sees that there is none.
  return { key: `${picture} ${slab?.grader} ${slab?.grade}`, card, slab, priceCents, ...more };
}
/** The same card in another color, which the example shop does not have. */
function inColor(picture: string, parallel: string, priceCents: number, more: More = {}): Stock {
  const { card, ...same } = like(picture, priceCents, more);
  if (card === undefined) throw new Error('A box has no color');
  return { ...same, key: `${picture} ${parallel}`, card: { ...card, parallel } };
}

export interface Neighbor {
  id: string;
  handle: string;
  displayName: string;
  booth: string;
  /** The first ones of a task come first. */
  stock: readonly Stock[];
}

const { steps } = businessConfig.wanted;
const { from: fewestWatchers } = businessConfig.watchers;

const SHOPS: readonly Omit<Neighbor, 'id'>[] = [
  {
    handle: 'test_paper_heron',
    displayName: 'Paper Heron Cards',
    booth: '7',
    stock: [
      like('harden', 22_500, { watchers: fewestWatchers + 9 }),
      like('young', 7_000, { task: { deal: 'held' } }),
      like('james', 8_500, { task: { deal: 'offered' } }),
      like('arkenberg', 1_000, { task: { deal: 'held' } }),
      inColor('tamarack', 'Gold', 6_000, { serial: '7/50', task: { watched: true } }),
    ],
  },
  {
    handle: 'test_tin_lantern',
    displayName: 'Tin Lantern Cards',
    booth: '14',
    stock: [
      like('harden', 25_500, { task: { deal: 'countered' } }),
      like('hachimura', 2_800, { task: { watched: true } }),
      like('mantle', 2_450_000, { task: { watched: true }, watchers: fewestWatchers + 4 }),
      like('morrell', 42_500, { task: { deal: 'offered' } }),
      like('arkenberg', 3_000, { slab: psa('9'), task: { deal: 'held' } }),
    ],
  },
  {
    handle: 'test_night_ferry',
    displayName: 'Night Ferry Cards',
    booth: '22',
    stock: [
      like('young', 6_200, { task: { deal: 'countered' } }),
      like('harden', 13_500, { slab: psa('9'), task: { deal: 'offered' } }),
      like('mantle', 2_600_000),
      like('arkenberg', 1_400, { task: { deal: 'held' } }),
      like('tamarack', 800),
      like('box', 10_500),
    ],
  },
  {
    handle: 'test_copper_otter',
    displayName: 'Copper Otter Cards',
    booth: '31',
    stock: [
      like('james', 7_800, { task: { watched: true, was: 7_000 } }),
      like('hachimura', 3_300, { task: { deal: 'held' } }),
      like('young', 3_000, { slab: psa('9') }),
      like('morrell', 48_000, { task: { deal: 'countered' } }),
      inColor('tamarack', 'Foil', 1_800, { task: { deal: 'offered' } }),
    ],
  },
  {
    handle: 'test_old_quilt',
    displayName: 'Old Quilt Cards',
    booth: '38',
    stock: [
      like('harden', 24_900, { task: { watched: true, was: 26_500 } }),
      like('james', 9_200, { task: { deal: 'countered' } }),
      like('hachimura', 2_700, { task: { deal: 'held' } }),
      like('tamarack', 1_000, { task: { deal: 'offered' } }),
      like('box', 11_800),
    ],
  },
];
export const NEIGHBORS: readonly Neighbor[] = SHOPS.map((shop, index) => ({
  id: idOf(1, index + 1),
  ...shop,
}));

/** What somebody looks for: a card of the neighbors, by its key. */
export interface Want {
  key: string;
  /** slab: only in the grade that it has there. */
  copy: WantCopy;
  /** The most that they pay. null = any price. */
  maxPriceCents: number | null;
}

/**
 * The want list of a test buyer. Each of them is at a booth. The example shop asks more for its own copies, so a tester who
 * makes one of them cheaper as the seller hears of it as the buyer.
 */
export const OWN_WANTS: readonly Want[] = [
  { key: 'tamarack Foil', copy: 'any', maxPriceCents: null },
  { key: 'young', copy: 'slab', maxPriceCents: 6_300 },
  { key: 'harden', copy: 'slab', maxPriceCents: 23_000 },
];

/** The first steps of "Wanted by", so that the numbers differ, or the highest one that there is. */
const stepAt = (place: number): number => steps[Math.min(place, steps.length - 1)] ?? 0;
/**
 * What the crowd looks for, and how many of them: as many as a step needs, whatever the steps are (D76).
 *
 * Five are of one sport, because the page of a card asks only for the list of its sport, and with fewer there is none. Each of
 * these five has a copy that no example puts on hold, or the list would be gone for half an hour.
 */
export const WANTED: readonly (Want & { people: number })[] = [
  { key: 'harden', copy: 'slab', maxPriceCents: null, people: stepAt(2) },
  { key: 'mantle', copy: 'any', maxPriceCents: null, people: stepAt(1) },
  { key: 'young', copy: 'slab', maxPriceCents: null, people: stepAt(0) },
  ...['morrell', 'tamarack', 'tamarack Gold', 'tamarack Foil'].map((key) => {
    return { key, copy: 'any' as const, maxPriceCents: null, people: stepAt(0) };
  }),
];
/** How many of them watch a card of each test shop. */
export const WATCH_OWN = fewestWatchers + 2;

/** More than there are people, or two of them would look like one. New ones come last, because the handles have them. */
const FIRST_NAMES =
  `Casey Morgan Riley Jordan Avery Quinn Rowan Skyler Emerson Harper Reese Dakota Finley Hayden Marley Parker Sawyer Tatum
  Ellis Blake Drew Remy Sage Shay`.split(/\s+/);
/** People who look for cards, watch some, and make offers to the test shops. Nobody has a last name, so none is anybody. */
export const CROWD = Array.from(
  { length: Math.max(...WANTED.map(({ people }) => people), fewestWatchers + 9) },
  (_, index) => {
    const name = FIRST_NAMES[index % FIRST_NAMES.length] ?? '';
    const number = index + 1;
    return {
      id: idOf(2, number),
      handle: `test_${name.toLowerCase()}_${number}`,
      displayName: `${name} ${String.fromCodePoint(65 + ((index * 7) % 26))}.`,
    };
  },
);
