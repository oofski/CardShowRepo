import { businessConfig } from '@app/config';
import { type Database, items } from '@app/db';
import { COUNTED_SALE_STATES } from '@app/domain';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';

import { HttpError } from './errors.ts';

const { cards: MOST } = businessConfig.collections;

/** What an owner has in their collection. Also what nobody else sees: without a name, or taken down by us. */
export const isKept = (sellerId: string) =>
  and(
    eq(items.sellerId, sellerId),
    isNotNull(items.inCollectionSince),
    inArray(items.saleState, [...COUNTED_SALE_STATES]),
  );

/** The caller holds the seller, so nobody else puts one in meanwhile. */
export async function refuseFull(db: Pick<Database, '$count'>, sellerId: string): Promise<void> {
  if ((await db.$count(items, isKept(sellerId))) < MOST) return;
  throw new HttpError(
    409,
    'collection_full',
    `A collection holds ${MOST.toLocaleString('en-US')} cards. Take one out first`,
  );
}
