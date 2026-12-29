import {
  chargebacks,
  type Database,
  disputes,
  offers,
  reports,
  sales,
  sellerAccounts,
  users,
} from '@app/db';
import { DEAL_SIDES, DEAL_STATES, PAYOUT_NEEDS, PLANS } from '@app/domain';
import { and, asc, desc, eq, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { LoadedAccount } from './accounts.ts';
import { adminNoticeSchema, listNoticesOf } from './admin-notices.ts';
import { centsSchema, idSchema } from './fields.ts';
import { isOwnCase } from './moderation.ts';
import { comesAfter, cutPage, microsecondsOf, type Page } from './pages.ts';
import { countShown } from './public-collections.ts';
import { loadRatings, ratingSummarySchema } from './ratings.ts';
import { payoutsOf } from './sellers.ts';

type Reader = Pick<Database, 'select' | '$count'>;

const payoutsSchema = z.object({
  enabled: z.boolean(),
  need: z
    .enum(PAYOUT_NEEDS)
    .nullable()
    .describe('support: Stripe has closed the account, and only a person can help (RUNBOOK)'),
  checkedAt: z.date().nullable().describe('When we last asked Stripe'),
});
/** What level 3 is decided on (D9). Nothing is counted for them, a person looks. */
const recordSchema = {
  plan: z.enum(PLANS),
  payouts: payoutsSchema,
  published: z.int().describe('Items that are published and not sold'),
  completedOnlineSales: z.int(),
};
const personSchema = {
  handle: z.string(),
  displayName: z.string(),
  status: z.enum(['active', 'suspended']),
  verificationLevel: z.int().min(0).max(3),
};

const NOTICES = 50;
const SALES = 100;
export const adminUserSchema = z
  .object({
    id: idSchema,
    ...personSchema,
    trusted: z.boolean().describe('The decision of an admin. It counts from level 2'),
    email: z.string().nullable(),
    emailConfirmed: z.boolean(),
    phone: z.string().nullable().describe('+12025550100'),
    phoneConfirmed: z.boolean(),
    createdAt: z.date(),
    notices: z
      .array(adminNoticeSchema)
      .describe(`What we have told this person, the newest first, ${NOTICES} at most`),
    openReports: z
      .int()
      .nullable()
      .describe(
        'About them, or what they sell or wrote. null = this is you or someone you work with',
      ),
    sales: z
      .array(
        z.object({
          id: idSchema,
          side: z.enum(DEAL_SIDES),
          title: z.string(),
          state: z.enum(DEAL_STATES),
          dueAt: z.date().nullable().describe('When the clock ends the present state'),
          amountCents: centsSchema.describe('What the buyer pays'),
        }),
      )
      .describe(
        `What they buy or sell at the moment, the next deadline first, ${SALES} at most. A suspension ends ` +
          'none of them: the clock or an admin does',
      ),
    seller: z
      .object({
        ...recordSchema,
        disputesLost: z.int().describe('Those that ended with a refund'),
        bankCases: z.int(),
        rating: ratingSummarySchema.nullable(),
      })
      .nullable(),
    collection: z
      .object({ cards: z.int() })
      .nullable()
      .describe('null = nobody else sees one: GET /collections/{handle} has nothing'),
  })
  .meta({ id: 'AdminUser' });

const sellerColumns = {
  seller: sellerAccounts,
  published: sql<number>`(select count(*)::int from app.items i where i.seller_id = ${sellerAccounts.id}
    and i.visibility <> 'private' and i.sale_state in ('available', 'reserved'))`,
  completedOnlineSales: sql<number>`(select count(*)::int from app.sales s where s.seller_id = ${sellerAccounts.id}
    and s.channel = 'online' and s.state = 'completed')`,
};
const viewRecord = ({
  seller,
  ...counts
}: {
  seller: typeof sellerAccounts.$inferSelect;
  published: number;
  completedOnlineSales: number;
}) => ({
  ...counts,
  plan: seller.plan,
  payouts: { ...payoutsOf(seller), checkedAt: seller.providerCheckedAt },
});

/** A person for an admin, with their email and phone number (D70), and never with their address. */
export async function loadAdminUser(
  db: Reader,
  adminId: string,
  user: LoadedAccount['user'],
): Promise<z.input<typeof adminUserSchema>> {
  const { id, handle, displayName, status, verificationLevel, email, phone, createdAt } = user;
  const [seller] = await db
    .select(sellerColumns)
    .from(sellerAccounts)
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(and(eq(users.id, id), eq(sellerAccounts.isShop, true)));
  const isTheirs = or(
    eq(sales.buyerId, id),
    seller === undefined ? undefined : eq(sales.sellerId, seller.seller.id),
  );
  const running = await db
    .select({ sale: sales, title: offers.itemTitle })
    .from(sales)
    .innerJoin(offers, eq(offers.id, sales.offerId))
    .where(and(isTheirs, isNotNull(sales.dueAt)))
    .orderBy(asc(sales.dueAt), asc(sales.id))
    .limit(SALES);
  return {
    id,
    handle,
    displayName,
    status,
    verificationLevel,
    trusted: user.trustedAt !== null,
    email,
    emailConfirmed: email !== null && user.emailConfirmedAt !== null,
    phone,
    phoneConfirmed: phone !== null && user.phoneConfirmedAt !== null,
    createdAt,
    notices: await listNoticesOf(db, adminId, id, NOTICES),
    openReports: await countOpenReports(db, adminId, id),
    sales: running.map(({ sale, title }) => ({
      id: sale.id,
      side: sale.buyerId === id ? 'buyer' : 'seller',
      title,
      state: sale.state,
      dueAt: sale.dueAt,
      amountCents: sale.chargedCents,
    })),
    seller:
      seller === undefined
        ? null
        : {
            ...viewRecord(seller),
            ...(await countTroubles(db, seller.seller.id)),
            rating: (await loadRatings(db, [id], 'seller')).get(id) ?? null,
          },
    collection: await countShown(db, id),
  };
}

/** Nobody learns that they or their colleagues were reported, also not an admin. */
async function countOpenReports(
  db: Reader,
  adminId: string,
  personId: string,
): Promise<number | null> {
  const [admin] = await db
    .select({ isOwn: isOwnCase(adminId, { subject: 'person', id: personId, personId }) })
    .from(users)
    .where(eq(users.id, adminId));
  if (admin === undefined || admin.isOwn) return null;
  return db.$count(reports, and(eq(reports.reportedUserId, personId), isNull(reports.closedAt)));
}

async function countTroubles(db: Reader, sellerId: string) {
  const [found] = await db
    .select({
      disputesLost: sql<number>`count(distinct ${disputes.id}) filter (where ${disputes.decision} = 'refunded')::int`,
      bankCases: sql<number>`count(distinct ${chargebacks.id})::int`,
    })
    .from(sales)
    .leftJoin(disputes, eq(disputes.saleId, sales.id))
    .leftJoin(chargebacks, eq(chargebacks.saleId, sales.id))
    .where(eq(sales.sellerId, sellerId));
  return found ?? { disputesLost: 0, bankCases: 0 };
}

export const adminSellerSchema = z
  .object({ ...personSchema, ...recordSchema, openedAt: z.date() })
  .meta({ id: 'AdminSeller' });

export const SELLER_LISTS = ['needs_us', 'trusted', 'all'] as const;
/** Without the ones whose closed account we have taken away: those can begin again. */
const needsUs = and(
  eq(sellerAccounts.payoutsNeed, 'support'),
  isNotNull(sellerAccounts.providerAccountId),
);
const IN_LIST: Record<(typeof SELLER_LISTS)[number], SQL | undefined> = {
  needs_us: needsUs,
  trusted: isNotNull(users.trustedAt),
  all: undefined,
};
export const countSellersInNeed = (db: Reader): Promise<number> =>
  db.$count(sellerAccounts, needsUs);

/** The review of sellers. Stripe checks who someone is, and we never see a document. */
export async function listSellers(
  db: Reader,
  { show, after, limit }: Page & { show: (typeof SELLER_LISTS)[number] },
) {
  const { createdAt, id } = sellerAccounts;
  const found = await db
    .select({ ...sellerColumns, owner: users, microseconds: microsecondsOf(createdAt) })
    .from(sellerAccounts)
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(and(eq(sellerAccounts.isShop, true), IN_LIST[show], comesAfter(createdAt, id, after)))
    .orderBy(desc(createdAt), desc(id))
    .limit(limit + 1);
  const { rows, next } = cutPage(found, limit, ({ seller, microseconds }) => ({
    id: seller.id,
    microseconds,
  }));
  return {
    sellers: rows.map(({ owner, microseconds: _microseconds, ...record }) => ({
      handle: owner.handle,
      displayName: owner.displayName,
      status: owner.status,
      verificationLevel: owner.verificationLevel,
      ...viewRecord(record),
      openedAt: record.seller.createdAt,
    })),
    next,
  };
}
