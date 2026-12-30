import { randomUUID } from 'node:crypto';

import {
  type Database,
  expenses,
  items,
  sales,
  shows,
  type Transaction,
  writeAudit,
} from '@app/db';
import {
  cleanTimeZone,
  COUNTED_SALE_STATES,
  profitReport,
  type ReportDays,
  REPORTED_STATES,
  reportMoments,
  saleProfit,
  type Takings,
} from '@app/domain';
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  type SQL,
  sql,
} from 'drizzle-orm';

import type { Author } from './catalog.ts';
import { total } from './count-rows.ts';
import { badQuery, HttpError } from './errors.ts';
import { idFor } from './ids.ts';
import { comesAfter, cutPage, microsecondsOf, type Page } from './pages.ts';
import { listSales, refuseUnknownShow, salesOf } from './sales.ts';

type Reader = Pick<Database, 'select'>;

/** Which part of the books. Without days it is everything. */
export interface ReportFilter extends ReportDays {
  timeZone?: string | undefined;
  showId?: string | undefined;
}

/** The time zone of a request. A phone says it, and nobody has checked it. */
export function readTimeZone(typed: string): string {
  const timeZone = cleanTimeZone(typed);
  if (timeZone === undefined) throw badQuery('/timeZone', 'not_a_time_zone');
  return timeZone;
}

/** The sales and the expenses that belong in a report. */
function readFilter(sellerId: string, { from, to, timeZone: typedZone, showId }: ReportFilter) {
  const timeZone = typedZone === undefined ? undefined : readTimeZone(typedZone);
  const hasDays = from !== undefined || to !== undefined;
  if (hasDays && timeZone === undefined) throw badQuery('/timeZone', 'required');
  if (from !== undefined && to !== undefined && from > to) throw badQuery('/to', 'before_from');
  const { start, end } = timeZone === undefined ? {} : reportMoments({ from, to }, timeZone);
  return {
    sold: and(
      salesOf({ sellerId }, { showId }),
      start === undefined ? undefined : gte(sales.soldAt, start),
      end === undefined ? undefined : lt(sales.soldAt, end),
    ),
    spent: and(
      eq(expenses.sellerId, sellerId),
      showId === undefined ? undefined : eq(expenses.showId, showId),
      from === undefined ? undefined : gte(expenses.spentOn, from),
      to === undefined ? undefined : lte(expenses.spentOn, to),
    ),
  };
}

const hasNoCost = sql`${items.costCents} is null`;
const isReported = inArray(sales.state, [...REPORTED_STATES]);

/** Some of the sales in a query. */
const sumOf = (which: SQL | undefined) => ({
  count: total(sql`count(*) filter (where ${which})`),
  revenueCents: total(sql`sum(${sales.chargedCents}) filter (where ${which})`),
});
const sumWithFees = (which: SQL | undefined) => ({
  ...sumOf(which),
  feesCents: total(sql`sum(${sales.chargedCents} - ${sales.sellerCents}) filter (where ${which})`),
});

/** What was sold and spent at each show. The key null has everything that belongs to none. */
async function loadTakings(
  db: Reader,
  { sold, spent }: ReturnType<typeof readFilter>,
): Promise<Map<string | null, Takings>> {
  const hasCost = and(isReported, isNotNull(items.costCents));
  const ofSales = await db
    .select({
      showId: sales.showId,
      known: {
        ...sumWithFees(hasCost),
        costCents: total(sql`sum(${items.costCents}) filter (where ${hasCost})`),
      },
      unknown: sumWithFees(and(isReported, isNull(items.costCents))),
      refunded: sumOf(eq(sales.state, 'refunded')),
    })
    .from(sales)
    .innerJoin(items, eq(items.id, sales.itemId))
    .where(sold)
    .groupBy(sales.showId);
  const ofExpenses = await db
    .select({ showId: expenses.showId, expensesCents: total(sql`sum(${expenses.amountCents})`) })
    .from(expenses)
    .where(spent)
    .groupBy(expenses.showId);

  const takings = new Map<string | null, Takings>();
  for (const { showId, ...row } of ofSales) takings.set(showId, { ...row, expensesCents: 0 });
  for (const { showId, expensesCents } of ofExpenses) {
    takings.set(showId, { ...(takings.get(showId) ?? NOTHING), expensesCents });
  }
  return takings;
}

const NONE = { count: 0, revenueCents: 0, feesCents: 0 };
const NOTHING: Takings = {
  known: { ...NONE, costCents: 0 },
  unknown: NONE,
  refunded: { count: 0, revenueCents: 0 },
  expensesCents: 0,
};

export async function loadReport(db: Reader, sellerId: string, filter: ReportFilter) {
  const takings = await loadTakings(db, readFilter(sellerId, filter));
  const [onHand] = await db
    .select({
      count: total(sql`count(*)`),
      costCents: total(sql`sum(${items.costCents})`),
      withoutCostCount: total(sql`count(*) filter (where ${hasNoCost})`),
    })
    .from(items)
    .where(and(eq(items.sellerId, sellerId), inArray(items.saleState, [...COUNTED_SALE_STATES])));
  if (onHand === undefined) throw new Error('A sum has one row');
  return { ...profitReport([...takings.values()]), onHand };
}

/** The same for each show, the newest first. The sums need every sale anyway: only the shows come in pages. */
export async function listShowReports(db: Reader, sellerId: string, { after, limit }: Page) {
  const takings = await loadTakings(db, readFilter(sellerId, {}));
  const showIds = [...takings.keys()].filter((id) => id !== null);
  const { id, name, startsAt, endsAt, timeZone } = shows;
  const found = await db
    .select({ id, name, startsAt, endsAt, timeZone, microseconds: microsecondsOf(startsAt) })
    .from(shows)
    .where(and(inArray(id, showIds), comesAfter(startsAt, id, after)))
    .orderBy(desc(startsAt), desc(id))
    .limit(limit + 1);
  const reportOf = (showId: string | null) => profitReport([takings.get(showId) ?? NOTHING]);
  const { rows, next } = cutPage(found, limit, (show) => show);
  return {
    shows: rows.map((show) => ({ show, ...reportOf(show.id) })),
    withoutShow: reportOf(null),
    next,
  };
}

/** Each sale with its cost and profit, without those that were refunded. */
export async function listSaleReports(
  db: Reader,
  sellerId: string,
  { after, limit, ...filter }: ReportFilter & Page,
) {
  const { sold } = readFilter(sellerId, filter);
  const { rows, next } = await listSales(db, and(sold, isReported), { after, limit });
  const itemIds = rows.map(({ sale }) => sale.itemId);
  const costs = await db
    .select({ id: items.id, costCents: items.costCents })
    .from(items)
    .where(inArray(items.id, itemIds));
  const costOf = new Map(costs.map((item) => [item.id, item.costCents]));
  return {
    sales: rows.map(({ sale, soldAt, title, show }) => {
      const { id, itemId, channel, priceCents, sellerCents, currency } = sale;
      const costCents = costOf.get(itemId) ?? null;
      return {
        id,
        item: { id: itemId, title },
        channel,
        priceCents,
        revenueCents: sale.chargedCents,
        feesCents: sale.chargedCents - sellerCents,
        costCents,
        profitCents: saleProfit(sellerCents, costCents),
        currency,
        show,
        soldAt,
      };
    }),
    next,
  };
}

export interface ExpenseInput {
  clientId?: string | undefined;
  /** null = not for a show. */
  showId: string | null;
  spentOn: string;
  amountCents: number;
  note: string;
}

/** The same clientId again adds nothing, as for an item. */
export async function addExpense(
  tx: Transaction,
  { sellerId, userId }: Author,
  { clientId, ...expense }: ExpenseInput,
): Promise<{ expenseId: string; isNew: boolean }> {
  const { showId, spentOn, amountCents } = expense;
  const id = clientId === undefined ? randomUUID() : idFor(sellerId, clientId);
  if ((await tx.$count(expenses, eq(expenses.id, id))) > 0) return { expenseId: id, isNew: false };
  if (showId !== null) await refuseUnknownShow(tx, showId);
  const added = await tx
    .insert(expenses)
    .values({ id, sellerId, ...expense })
    .onConflictDoNothing({ target: expenses.id }) // the same request at the same moment
    .returning({ id: expenses.id });
  const isNew = added.length === 1;
  if (isNew) {
    await writeAudit(tx, {
      actorId: userId,
      action: 'expense.added',
      entity: 'expense',
      entityId: id,
      after: { sellerId, showId, spentOn, amountCents },
    });
  }
  return { expenseId: id, isNew };
}

export async function deleteExpense(
  tx: Transaction,
  { sellerId, userId }: Author,
  expenseId: string,
): Promise<void> {
  const [deleted] = await tx
    .delete(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.sellerId, sellerId)))
    .returning();
  if (deleted === undefined) throw noSuchExpense();
  const { showId, spentOn, amountCents } = deleted;
  await writeAudit(tx, {
    actorId: userId,
    action: 'expense.deleted',
    entity: 'expense',
    entityId: expenseId,
    before: { sellerId, showId, spentOn, amountCents },
  });
}

const noSuchExpense = () => new HttpError(404, 'not_found', 'There is no such expense');

function selectExpenses(db: Reader, where: SQL | undefined, limit: number) {
  const { id, spentOn, amountCents, currency, note } = expenses;
  const show = { id: shows.id, name: shows.name };
  return db
    .select({
      id,
      show,
      spentOn,
      amountCents,
      currency,
      note,
      microseconds: microsecondsOf(spentOn),
    })
    .from(expenses)
    .leftJoin(shows, eq(shows.id, expenses.showId))
    .where(where)
    .orderBy(desc(spentOn), desc(id))
    .limit(limit);
}

export async function loadExpense(db: Reader, expenseId: string) {
  const [expense] = await selectExpenses(db, eq(expenses.id, expenseId), 1);
  if (expense === undefined) throw noSuchExpense();
  return expense;
}

/** The newest day first. */
export async function listExpenses(
  db: Reader,
  sellerId: string,
  { showId, after, limit }: Page & { showId?: string | undefined },
) {
  const found = await selectExpenses(
    db,
    and(readFilter(sellerId, { showId }).spent, comesAfter(expenses.spentOn, expenses.id, after)),
    limit + 1,
  );
  const { rows, next } = cutPage(found, limit, (expense) => expense);
  return { expenses: rows, next };
}
