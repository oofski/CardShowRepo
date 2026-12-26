import {
  bids,
  createDatabase,
  type Database,
  isBidOpen,
  moneyMoves,
  offers,
  sales,
  users,
} from '@app/db';
import type { PaymentProvider } from '@app/providers';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { Pool } from 'pg';

import type { LoadedAccount } from './accounts.ts';
import { HttpError } from './errors.ts';

type Reader = Pick<Database, '$count' | 'select'>;

/**
 * Their customer at the payment provider, which holds their cards. Two first requests at once get the same one,
 * and the one that is saved first stays.
 */
export async function findCustomer(
  pool: Pool,
  payments: PaymentProvider,
  { id: userId, user }: LoadedAccount,
): Promise<string> {
  if (user.providerCustomerId !== null) return user.providerCustomerId;
  const { customerRef } = await payments.createCustomer({ userId });
  const [saved] = await createDatabase(pool)
    .update(users)
    .set({ providerCustomerId: sql`coalesce(${users.providerCustomerId}, ${customerRef})` })
    .where(eq(users.id, userId))
    .returning({ customerRef: users.providerCustomerId });
  if (!saved?.customerRef) throw new Error('The customer was not saved');
  return saved.customerRef;
}

/** Their cards, as the provider has them now. We store nothing of a card but its reference. */
export async function listCards(payments: PaymentProvider, { user }: LoadedAccount) {
  if (user.providerCustomerId === null) return [];
  const cards = await payments.listCards(user.providerCustomerId);
  return cards.map(({ ref: id, ...card }) => ({ id, ...card }));
}

/** Removes a card, unless something that is not paid yet would be charged to it. */
export async function removeCard(
  db: Reader,
  payments: PaymentProvider,
  { id: buyerId, user }: LoadedAccount,
  cardRef: string,
): Promise<void> {
  const isOffered = and(
    eq(offers.buyerId, buyerId),
    eq(offers.paymentMethodRef, cardRef),
    eq(offers.status, 'open'),
    gt(offers.expiresAt, sql`now()`),
  );
  const isBid = and(eq(bids.buyerId, buyerId), eq(bids.paymentMethodRef, cardRef), isBidOpen);
  const isCharged = and(eq(sales.buyerId, buyerId), eq(sales.state, 'reserved'));
  const [unpaid] = await db
    .select({ id: sales.id })
    .from(sales)
    .innerJoin(moneyMoves, eq(moneyMoves.saleId, sales.id))
    .where(and(isCharged, eq(moneyMoves.paymentMethodRef, cardRef)))
    .limit(1);
  const isUsed =
    unpaid !== undefined ||
    (await db.$count(offers, isOffered)) > 0 ||
    (await db.$count(bids, isBid)) > 0;
  if (isUsed) {
    throw new HttpError(409, 'in_use', 'An open offer, an open bid or an unpaid purchase uses it');
  }
  const customerRef = user.providerCustomerId;
  if (customerRef === null || !(await payments.removeCard({ customerRef, cardRef }))) {
    throw new HttpError(404, 'not_found', 'There is no such card');
  }
}
