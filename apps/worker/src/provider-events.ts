import {
  createDatabase,
  type Database,
  moneyMoves,
  type QueueWorker,
  sellerAccounts,
  subscriptions,
  webhookEvents,
} from '@app/db';
import { copyChargeback, stepSale, syncPayouts, syncPlan } from '@app/payments';
import { eq, or, sql } from 'drizzle-orm';

import type { MoneyJobDependencies } from './worker.ts';

/** provider.event. */
export async function registerProviderEvents(
  worker: QueueWorker,
  deps: MoneyJobDependencies,
): Promise<void> {
  await worker.handle('provider.event', ({ eventId }) => handleEvent(deps, eventId), 5);
}

type EventRow = typeof webhookEvents.$inferSelect;

/**
 * Looks at what a webhook was about. It never believes the event itself, so a late or a swapped one does no
 * harm. When this fails the job is repeated, and the event stays open until then.
 */
export async function handleEvent(deps: MoneyJobDependencies, eventId: string): Promise<void> {
  const db = createDatabase(deps.pool);
  const isThis = eq(webhookEvents.id, eventId);
  const [event] = await db.select().from(webhookEvents).where(isThis);
  if (event === undefined || event.processedAt !== null) return;
  await lookAgain(deps, db, event);
  await db
    .update(webhookEvents)
    .set({ processedAt: sql`now()` })
    .where(isThis);
}

/** What we do not find is not ours: staging and developers can share an account at the provider. */
async function lookAgain(
  deps: MoneyJobDependencies,
  db: Database,
  { about, objectRef, createdAt }: EventRow,
): Promise<void> {
  switch (about) {
    case 'payment':
    case 'transfer': {
      const saleId = await findSale(db, objectRef);
      return saleId === undefined ? undefined : stepSale(deps, saleId);
    }
    case 'refund': {
      const saleId =
        (await findSale(db, objectRef)) ?? (await findSaleOfRefund(deps, db, objectRef, createdAt));
      return saleId === undefined ? undefined : stepSale(deps, saleId);
    }
    case 'chargeback':
      return copyChargeback(deps, objectRef);
    case 'seller_account': {
      const [seller] = await db
        .select({ id: sellerAccounts.id })
        .from(sellerAccounts)
        .where(eq(sellerAccounts.providerAccountId, objectRef));
      return seller === undefined ? undefined : syncPayouts(deps, seller.id);
    }
    case 'subscription': {
      const { providerSubscriptionId, providerCheckoutId, sellerId } = subscriptions;
      const [found] = await db
        .select({ sellerId })
        .from(subscriptions)
        .where(or(eq(providerSubscriptionId, objectRef), eq(providerCheckoutId, objectRef)));
      return found === undefined ? undefined : syncPlan(deps, found.sellerId);
    }
  }
}

async function findSale(db: Database, providerRef: string): Promise<string | undefined> {
  const [move] = await db
    .select({ saleId: moneyMoves.saleId })
    .from(moneyMoves)
    .where(eq(moneyMoves.providerRef, providerRef));
  return move?.saleId;
}

/** Of one that somebody made by hand at the provider: we know the payment, and not the refund. */
async function findSaleOfRefund(
  { payments }: MoneyJobDependencies,
  db: Database,
  refundRef: string,
  toldAt: Date,
): Promise<string | undefined> {
  const aDayBefore = new Date(toldAt.getTime() - 24 * 60 * 60_000);
  const refund = (await payments.listRefunds(aDayBefore)).find(({ ref }) => ref === refundRef);
  return refund && findSale(db, refund.paymentRef);
}
