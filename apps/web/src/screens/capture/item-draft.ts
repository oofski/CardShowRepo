import { cleanCertNumber, type Grader } from '@app/domain';

import type { Answer, Input } from '../../api/call.ts';
import type { Item } from '../../offline/copy.ts';
import type { AddBody } from '../../offline/entries.ts';
import type { Badged } from '../../parts/Badge.tsx';
import { nameOf } from '../stock/stock.ts';

// What somebody changes about an own card, before it is saved. Nothing in here asks the browser or the API.

type Card = Answer<'GET /v1/cards'>['cards'][number];
type Change = Omit<Input<'PATCH /v1/items/{itemId}'>['body'], 'version'>;

/** What the form has. An empty text is nothing, and an amount that nobody can read is undefined. */
export interface Fields {
  /** '' = not in a slab. */
  grader: Grader | '';
  certNumber: string;
  grade: string;
  serial: string;
  priceCents: number | null | undefined;
  /** For the staff it is always null, and they never send it. */
  costCents: number | null | undefined;
  visibility: Item['visibility'];
  ships: boolean;
}

/** Which card or box it is: one of the catalog, or as somebody has typed it. */
export type Which =
  | { cardId: string; card: Card | NonNullable<AddBody['card']> }
  | { card: NonNullable<AddBody['card']>; cardId?: undefined }
  | { sealedProductId: string; name: string }
  | { sealedProduct: NonNullable<AddBody['sealedProduct']> };

/** What the API has, as far as this page cares. The copy on the phone has it too. */
type Known = Pick<
  Item,
  | 'card'
  | 'sealedProduct'
  | 'slab'
  | 'serial'
  | 'priceCents'
  | 'costCents'
  | 'visibility'
  | 'ships'
  | 'saleState'
>;

export const fieldsOf = (item: Known): Fields => ({
  grader: item.slab?.grader ?? '',
  certNumber: item.slab?.certNumber ?? '',
  grade: item.slab?.grade ?? '',
  serial: item.serial ?? '',
  priceCents: item.priceCents,
  costCents: item.costCents ?? null,
  visibility: item.visibility,
  ships: item.ships,
});

/** Only what somebody has really changed. */
export function without(typed: Partial<Fields>, saved: Fields): Partial<Fields> {
  return Object.fromEntries(
    Object.entries(typed).filter(([name, value]) => saved[name as keyof Fields] !== value),
  );
}

export const slabOf = ({
  grader,
  certNumber,
  grade,
}: Pick<Fields, 'grader' | 'certNumber' | 'grade'>): NonNullable<AddBody['slab']> | null =>
  grader === ''
    ? null
    : {
        grader,
        ...(certNumber.trim() !== '' && { certNumber: certNumber.trim() }),
        ...(grade !== '' && { grade }),
      };

/** The same for the parts that show it. */
export const badgeOf = ({ grader, certNumber, grade }: Fields): Badged['slab'] =>
  grader === '' ? null : { grader, certNumber: certNumber || null, grade: grade || null };

const has = (typed: Partial<Fields>, ...names: (keyof Fields)[]) =>
  names.some((name) => name in typed);

/**
 * What goes to the API at first: all but who can see it. That is a request of its own, because the API can refuse it, and
 * then the rest has to be saved all the same.
 */
export function changeOf(
  typed: Partial<Fields>,
  which: Which | undefined,
  item: Known,
): Change | undefined {
  const all = { ...fieldsOf(item), ...typed };
  const { priceCents, costCents, serial } = all;
  const change: Change = {
    ...(which && idsOf(which)),
    // The API takes a slab only as a whole.
    ...(has(typed, 'grader', 'certNumber', 'grade') && { slab: slabOf(all) }),
    ...(has(typed, 'serial') && { serial: serial.trim() === '' ? null : serial.trim() }),
    ...(has(typed, 'priceCents') && priceCents !== undefined && { priceCents }),
    ...(has(typed, 'costCents') && costCents !== undefined && { costCents }),
  };
  return Object.keys(change).length === 0 ? undefined : change;
}

/** The part of a request that says which card it is. */
export function idsOf(
  which: Which,
): Pick<AddBody, 'cardId' | 'card' | 'sealedProductId' | 'sealedProduct'> {
  if ('sealedProduct' in which) return { sealedProduct: which.sealedProduct };
  if ('sealedProductId' in which) return { sealedProductId: which.sealedProductId };
  return which.cardId === undefined ? { card: which.card } : { cardId: which.cardId };
}

/** Who can see it and how it is sold, when somebody wants that to be different. */
export function showingOf(
  { visibility, ships }: Partial<Fields>,
  item: Known,
): Partial<Pick<Fields, 'visibility' | 'ships'>> | undefined {
  const change = {
    ...(visibility !== undefined && visibility !== item.visibility && { visibility }),
    ...(ships !== undefined && ships !== item.ships && { ships }),
  };
  return Object.keys(change).length === 0 ? undefined : change;
}

/**
 * Whether the API has this already. After an answer got lost, the same request is refused as the change of somebody else,
 * and it was us.
 */
export function isSaved(change: Change, item: Known): boolean {
  const { cardId, card, sealedProductId, sealedProduct, slab, serial, ...rest } = change;
  const isPartOf = (typed: object | undefined, saved: object | null) =>
    typed === undefined ||
    (saved !== null &&
      Object.entries(typed).every(([name, value]) => Reflect.get(saved, name) === value));
  const saved = fieldsOf(item);
  const isSlab =
    slab === undefined ||
    (slab === null
      ? item.slab === null
      : slab.grader === saved.grader &&
        (slab.grade ?? '') === saved.grade &&
        (slab.certNumber === undefined
          ? saved.certNumber === ''
          : cleanCertNumber(slab.grader, slab.certNumber) === saved.certNumber));
  return (
    (cardId === undefined || cardId === item.card?.id) &&
    (sealedProductId === undefined || sealedProductId === item.sealedProduct?.id) &&
    isPartOf(card, item.card) &&
    isPartOf(sealedProduct, item.sealedProduct) &&
    isSlab &&
    (serial === undefined || (serial ?? '') === saved.serial) &&
    isPartOf(rest, item)
  );
}

/** The fields that somebody else has changed while this person typed something else into them. */
export const changedMeanwhile = (
  typed: Partial<Fields>,
  before: Fields,
  after: Fields,
): ReadonlySet<keyof Fields> =>
  new Set(
    (Object.keys(typed) as (keyof Fields)[]).filter(
      (name) => before[name] !== after[name] && typed[name] !== after[name],
    ),
  );

/** How the parts of the app show it. */
export function nameOfWhich(which: Which, slab: Badged['slab']): Badged | string {
  if ('sealedProductId' in which) return which.name;
  if ('sealedProduct' in which) return nameOf(which) ?? '';
  // The two only differ in what they leave out.
  const { makerCode: _makerCode, ...card } = which.card;
  return { ...nameOf({ card }), slab: slab ?? null };
}

/** So many of the last cards are offered. */
const LAST = 10;

/** The cards of the shop that were named last, each once. A seller often has several of one card, or of one set. */
export function lastCards(items: readonly Item[], exceptFor: string): Card[] {
  const cards = new Map<string, Card>();
  const byTime = items
    .filter(({ id, card }) => id !== exceptFor && card !== null)
    .toSorted((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  for (const { card } of byTime) if (card !== null && cards.size < LAST) cards.set(card.id, card);
  return [...cards.values()];
}
