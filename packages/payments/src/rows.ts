import {
  createDatabase,
  type LockedSale,
  lockSale,
  moneyMoves,
  sales,
  type Transaction,
  users,
} from '@app/db';
import type { MoneyMove } from '@app/domain';
import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';

import type { PaymentDependencies } from './dependencies.ts';

export type MoneyRow = typeof moneyMoves.$inferSelect;

export const isRow = (saleId: string, kind: MoneyMove) =>
  and(eq(moneyMoves.saleId, saleId), eq(moneyMoves.kind, kind));

const noSale = () => new Error('There is no such sale');

/** A sale and how its money has moved, without a lock: it only says what to ask the provider. */
export async function readSale({ pool }: PaymentDependencies, saleId: string) {
  const db = createDatabase(pool);
  const [found] = await db
    .select({
      sale: sales,
      isDue: sql<boolean>`coalesce(${sales.dueAt} <= now(), false)`,
      customerRef: users.providerCustomerId,
    })
    .from(sales)
    .leftJoin(users, eq(users.id, sales.buyerId))
    .where(eq(sales.id, saleId));
  if (found === undefined) throw noSale();
  const rows = await db.select().from(moneyMoves).where(eq(moneyMoves.saleId, saleId));
  const moves: Partial<Record<MoneyMove, MoneyRow>> = {};
  for (const row of rows) moves[row.kind] = row;
  return { ...found, moves };
}
export type ReadSale = Awaited<ReturnType<typeof readSale>>;

export async function lockThis(tx: Transaction, saleId: string): Promise<LockedSale> {
  const locked = await lockSale(tx, saleId);
  if (locked === undefined) throw noSale();
  return locked;
}

/**
 * Tells a person about something that only they can settle, and not again at each look. No message of an error
 * leaves the process (D5), so they find the sale by the same word in money_moves.problem.
 */
export async function tellOnce(
  { pool, reportError }: PaymentDependencies,
  saleId: string,
  kind: MoneyMove,
  problem: string,
): Promise<void> {
  const isNew = or(isNull(moneyMoves.problem), ne(moneyMoves.problem, problem));
  const told = await createDatabase(pool)
    .update(moneyMoves)
    .set({ problem })
    .where(and(isRow(saleId, kind), isNew))
    .returning({ id: moneyMoves.id });
  if (told.length === 0) return;
  const words = { name: 'SaleProblem', code: problem };
  reportError(Object.assign(new Error('Someone has to look at this sale'), words), {});
}
