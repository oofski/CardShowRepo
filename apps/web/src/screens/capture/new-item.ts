import type { Grader } from '@app/domain';

import type { AddBody } from '../../offline/entries.ts';
import { readMoney } from '../../text/money.ts';
import type { Line } from '../stock/stock.ts';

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
