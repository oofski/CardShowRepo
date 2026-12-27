import { type Grader, printedUpc } from '@app/domain';

import type { Scanned } from '../../capture/accept.ts';
import type { NewItem } from '../../capture/keep.ts';
import type { AddBody } from '../../offline/entries.ts';
import { readMoney } from '../../text/money.ts';
import type { Line } from '../stock/stock.ts';
import type { Box } from './use-box.ts';

/** What somebody says about a slab or a box after its code was read. Amounts as they are typed. */
export interface Draft {
  grade: string;
  price: string;
  cost: string;
  /** Only of boxes: so many of the same, and which one it is when nobody else knew it. */
  count: number;
  box?: NonNullable<AddBody['sealedProduct']>;
}
export const EMPTY_DRAFT: Draft = { grade: '', price: '', cost: '', count: 1 };

/** Undefined: nobody can tell what one of the amounts is. */
export function amountsOf(
  { price, cost }: Draft,
  hasCost: boolean,
): Pick<AddBody, 'priceCents' | 'costCents'> | undefined {
  const [priceCents, costCents] = [readMoney(price), hasCost ? readMoney(cost) : null];
  if (priceCents === undefined || costCents === undefined) return undefined;
  // Nobody but the owner may send a cost, not even an empty one.
  return { priceCents, ...(costCents !== null && { costCents }) };
}

/** What goes into the queue: one slab, or as many boxes as somebody has said. */
export function newItems(
  scanned: Scanned,
  { grade, count }: Draft,
  box: Box,
  rest: AddBody,
): Omit<NewItem, 'sellerId'>[] {
  if (scanned.what === 'slab') {
    const { grader, certNumber } = scanned;
    if (grader === undefined) return []; // the page has asked for it before
    const slab = { grader, certNumber, ...(grade !== '' && { grade }) };
    return [{ title: `${grader} ${certNumber}`, body: { ...rest, slab } }];
  }
  const { upc } = scanned;
  const { body, name = `Box ${printedUpc(upc)}` } = box;
  // Without a body nobody could say yet which box it is, and the page Waiting asks for it.
  const one =
    body === undefined
      ? { title: name, body: rest, upc }
      : { title: name, body: { ...rest, ...body } };
  return Array.from({ length: count }, () => one);
}

/** The own card with this number, unless it is sold and the API knows that. */
export const lineOfSlab = (
  lines: readonly Line[],
  grader: Grader,
  certNumber: string,
): Line | undefined =>
  lines.find(
    ({ name }) =>
      typeof name !== 'string' &&
      name.slab?.grader === grader &&
      name.slab.certNumber === certNumber,
  );
