import {
  type Database,
  itemPhotos,
  items,
  listings,
  offers,
  sales,
  sellerAccounts,
  users,
  waitlist,
} from '@app/db';
import { lastDays, REPORTED_STATES, type Slot } from '@app/domain';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  notInArray,
  type SQL,
  sql,
} from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { publicSellerSchema, showSchema } from './fields.ts';
import { loadNextShow } from './shows.ts';

type Reader = Pick<Database, 'select' | '$count'>;

const number = z.int().min(0);
/** Never add what a seller has paid for a card or has earned with it: only the owner of a shop may know that (Q17). */
const numbers = {
  newPeople: number.describe('Accounts'),
  newShops: number,
  listed: number.describe('Cards and boxes that were put up for sale for the first time'),
  offers: number.describe(
    'A counteroffer belongs to the offer that it answers, and is not counted',
  ),
  sales: number.describe('On the day when they were sold. Without those that were paid back'),
  salesCents: number.describe('What these cards were sold for, without shipping'),
};
type Numbers = Record<keyof typeof numbers, number>;

export const businessSchema = z.object({
  from: z.iso.date(),
  to: z.iso.date().describe('Today on the clock of zone. It is not over yet'),
  period: z.object(numbers),
  before: z.object(numbers).describe('The same for as many days right before that'),
  slots: z
    .array(z.object({ from: z.iso.date(), to: z.iso.date(), ...numbers }))
    .describe(
      'The period in pieces, the oldest first, also those without anything: days, and for 90 days weeks. The ' +
        'first of these weeks has only 6 days',
    ),
  now: z.object({
    forSale: z.object({
      count: number.describe('What everybody can find, as in GET /listings'),
      askCents: number.describe('What they ask together'),
      withoutPrice: number.describe('Ask me, or coming soon. They are not in askCents'),
    }),
    people: number,
    shops: number,
    waitlist: number,
  }),
  topShops: z
    .array(publicSellerSchema.extend({ sales: number, salesCents: number }))
    .describe('Of the period, by the number of sales. 5 at most'),
  show: showSchema
    .nullable()
    .describe('The one that is on, or the next one. null = none is planned'),
});

const PIECES = { 7: 1, 30: 1, 90: 7 } as const;
export type Days = keyof typeof PIECES;

/** Postgres adds integers up in a bigint, and the driver returns that as text. */
const total = (sum: SQL) => sql`coalesce(${sum}, 0)`.mapWith(Number);
const salesCents = total(sql`sum(${sales.priceCents})`);
/** It counts when it was paid, and not any more when the money went back. */
const isSold = inArray(sales.state, [...REPORTED_STATES]);

/** How the business does, in numbers. `timeZone`: whose days these are. */
export async function loadBusiness(
  db: Reader,
  { days, timeZone }: { days: Days; timeZone: string },
  now = new Date(),
): Promise<z.input<typeof businessSchema>> {
  const slots = lastDays({ days, step: PIECES[days] }, timeZone, now);
  const [before, period] = lastDays({ days: 2 * days, step: days }, timeZone, now);
  if (before === undefined || period === undefined) throw new Error('A period has days');
  const countOf = (rows: Rows) => countRows(db, [before, ...slots], rows);

  const people = await countOf({ table: users, time: users.createdAt });
  const isShop = eq(sellerAccounts.isShop, true); // the others only keep a collection
  const shops = await countOf({
    table: sellerAccounts,
    time: sellerAccounts.createdAt,
    where: isShop,
  });
  const listed = await countOf({ table: items, time: items.firstListedAt });
  const made = await countOf({
    table: offers,
    time: offers.createdAt,
    // Nobody has made the one that stands for an accepted bid.
    where: and(isNull(offers.parentOfferId), isNull(offers.bidId)),
  });
  const sold = await countOf({
    table: sales,
    time: sales.soldAt,
    where: isSold,
    cents: salesCents,
  });

  const [ofBefore = NOTHING, ...ofSlots] = [before, ...slots].map((_, index) => ({
    newPeople: people(index).count,
    newShops: shops(index).count,
    listed: listed(index).count,
    offers: made(index).count,
    sales: sold(index).count,
    salesCents: sold(index).cents,
  }));
  return {
    from: period.from,
    to: period.to,
    period: ofSlots.reduce(add, NOTHING),
    before: ofBefore,
    slots: slots.map(({ from, to }, index) => ({ from, to, ...(ofSlots[index] ?? NOTHING) })),
    now: {
      forSale: await countListings(db),
      people: await db.$count(users),
      shops: await db.$count(sellerAccounts, isShop),
      waitlist: await db.$count(waitlist),
    },
    topShops: await findTopShops(db, period),
    show: await loadNextShow(db),
  };
}

const NOTHING: Numbers = {
  newPeople: 0,
  newShops: 0,
  listed: 0,
  offers: 0,
  sales: 0,
  salesCents: 0,
};
const add = (a: Numbers, b: Numbers): Numbers => ({
  newPeople: a.newPeople + b.newPeople,
  newShops: a.newShops + b.newShops,
  listed: a.listed + b.listed,
  offers: a.offers + b.offers,
  sales: a.sales + b.sales,
  salesCents: a.salesCents + b.salesCents,
});

interface Rows {
  table: PgTable;
  time: PgColumn;
  where?: SQL | undefined;
  cents?: SQL<number>;
}

/** How many rows are in each of these pieces of time, which follow one another. Postgres knows other names of places. */
async function countRows(
  db: Reader,
  slots: readonly Slot[],
  { table, time, where, cents = sql<number>`0` }: Rows,
): Promise<(index: number) => { count: number; cents: number }> {
  const [first, last] = [slots[0], slots.at(-1)];
  if (first === undefined || last === undefined) throw new Error('Nothing to count in');
  const starts = `{${slots.map(({ startsAt }) => startsAt.toISOString()).join(',')}}`;
  const rows = await db
    .select({
      slot: sql<number>`width_bucket(${time}, ${starts}::timestamptz[])`, // from 1 on
      count: count(),
      cents,
    })
    .from(table)
    .where(and(gte(time, first.startsAt), lt(time, last.endsAt), where))
    .groupBy(sql`1`);
  const found = new Map(rows.map((row) => [row.slot - 1, row]));
  return (index) => found.get(index) ?? { count: 0, cents: 0 };
}

/** Not those of a seller who is locked out: nobody finds them. */
async function countListings(db: Reader) {
  const locked = db
    .select({ id: sellerAccounts.id })
    .from(sellerAccounts)
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(eq(users.status, 'suspended'));
  const [sums] = await db
    .select({
      count: count(),
      askCents: total(sql`sum(${listings.priceCents})`),
      withoutPrice: total(sql`count(*) filter (where ${isNull(listings.priceCents)})`),
    })
    .from(listings)
    .where(notInArray(listings.sellerId, locked));
  return sums ?? { count: 0, askCents: 0, withoutPrice: 0 };
}

const TOP_SHOPS = 5;
const findTopShops = (db: Reader, { startsAt, endsAt }: Slot) =>
  db
    .select({
      handle: users.handle,
      displayName: users.displayName,
      sales: count(),
      salesCents,
    })
    .from(sales)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, sales.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(and(gte(sales.soldAt, startsAt), lt(sales.soldAt, endsAt), isSold))
    .groupBy(users.id)
    .orderBy(desc(count()), desc(salesCents), asc(users.handle))
    .limit(TOP_SHOPS);

export const photoWorkSchema = z.object({
  working: number.describe('Uploaded, and their pictures are being made or wait for that'),
  oldestAt: z.date().nullable().describe('Since when the oldest of them waits'),
  refused: number.describe('In the last 7 days'),
  storedBytes: number.describe('All files of the photos of cards'),
});

export async function loadPhotoWork(db: Reader): Promise<z.input<typeof photoWorkSchema>> {
  const { status, updatedAt, storedBytes } = itemPhotos;
  const isWorking = eq(status, 'processing');
  const [found] = await db
    .select({
      working: total(sql`count(*) filter (where ${isWorking})`),
      oldestAt: sql<Date | null>`min(${updatedAt}) filter (where ${isWorking})`.mapWith(updatedAt),
      refused: total(
        sql`count(*) filter (where ${eq(status, 'rejected')} and ${updatedAt} > now() - interval '7 days')`,
      ),
      storedBytes: total(sql`sum(${storedBytes})`),
    })
    .from(itemPhotos);
  return found ?? { working: 0, oldestAt: null, refused: 0, storedBytes: 0 };
}
