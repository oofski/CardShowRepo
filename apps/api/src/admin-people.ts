import { type Database, listings, sellerAccounts, users } from '@app/db';
import {
  and,
  count,
  desc,
  eq,
  ilike,
  inArray,
  isNotNull,
  like,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { INVISIBLE } from './fields.ts';
import { comesAfter, cutPage, microsecondsOf } from './pages.ts';
import { withoutWildcards } from './public-cards.ts';

type Reader = Pick<Database, 'select'>;

/**
 * What an admin types to find somebody, and which page of the answer. All of it is in the body and nothing in the
 * address: a server between us and them can write addresses into its log.
 */
export const contactSearchSchema = z.strictObject({
  q: z
    .string()
    // A number that is copied from somewhere often has signs around it that nobody sees, and so has a ⚾️ from a phone.
    .overwrite((text) => text.replaceAll(/\p{C}/gu, '').replaceAll(INVISIBLE, '').trim())
    .max(100)
    .default('')
    .describe('A part of what is searched. A phone number is found however it is typed'),
  after: z.string().max(100).optional().describe('"next" of the page before'),
  limit: z.int().min(1).max(100).default(30),
});

// An iPhone writes O’Neal, and a computer O'Neal. The same list as in foldText().
const APOSTROPHES = '’‘‛`´ʻʼ＇';
const ACCENTS = String.raw`[\u0300-\u036f]`;
/** The letters as everybody can type them: Nuñez is Nunez. In the same steps as plainName(). */
const plainText = (text: string): string =>
  text
    .replaceAll(new RegExp(`[${APOSTROPHES}]`, 'g'), "'")
    .normalize('NFKD')
    .replaceAll(new RegExp(ACCENTS, 'g'), '');
/** A name for hasPart(). An email and a handle only have plain letters. */
function plainName(name: PgColumn): SQL {
  const straight = sql`translate(${name}, ${APOSTROPHES}, ${"'".repeat(APOSTROPHES.length)})`;
  return sql`regexp_replace(normalize(${straight}, nfkd), ${ACCENTS}, '', 'g')`;
}

/** Whether what somebody typed is a part of one of these texts, or of the phone number. */
export function hasPart(
  q: string,
  texts: readonly (PgColumn | SQL)[],
  phone: PgColumn,
): SQL | undefined {
  if (q === '') return undefined;
  // It is in the database as +12025550100.
  const digits = /^[\d\s()+./\p{Pd}]+$/u.test(q) ? q.replaceAll(/\D/g, '') : '';
  return or(
    ...texts.map((text) => ilike(text, anywhere(plainText(q)))),
    digits === '' ? undefined : like(phone, q.startsWith('+') ? `+${digits}%` : `%${digits}%`),
  );
}
const anywhere = (text: string) => `%${withoutWildcards(text)}%`;

export const PEOPLE_LISTS = ['all', 'shops', 'locked'] as const;
export const peopleSearchSchema = contactSearchSchema.extend({
  show: z.enum(PEOPLE_LISTS).default('all').describe('locked: those who are locked out'),
});

export const adminUserLineSchema = z
  .object({
    handle: z.string(),
    displayName: z.string(),
    email: z.string().nullable().describe('null = none that is confirmed'),
    phone: z.string().nullable().describe('+12025550100. null = none that is confirmed'),
    status: z.enum(['active', 'suspended']),
    hasShop: z.boolean().describe('Of their own'),
    cardsForSale: z
      .int()
      .describe(
        'With boxes. What everybody finds, as in GET /listings, so 0 for somebody locked out',
      ),
    createdAt: z.date(),
  })
  .meta({ id: 'AdminUserLine' });

/** Everybody with an account, the newest first, with how to reach them. Only ever for admins (D70). */
export async function findPeople(
  db: Reader,
  { q, show, after, limit }: z.output<typeof peopleSearchSchema>,
) {
  const { createdAt, id, handle, displayName, email, phone, status } = users;
  const ownShop = and(eq(sellerAccounts.ownerUserId, id), eq(sellerAccounts.isShop, true));
  const inList = {
    all: undefined,
    shops: isNotNull(sellerAccounts.id),
    locked: eq(status, 'suspended'),
  }[show];
  const isWanted = and(
    inList,
    or(
      hasPart(q, [handle, plainName(displayName), email], phone),
      q.startsWith('@') ? ilike(handle, anywhere(q.slice(1))) : undefined, // as the app shows it
    ),
  );
  // Whoever has just this handle stands at the top, as if they had joined last: many others can have it as a part.
  const joinedAt = sql`case when ${handle} = ${q.replace(/^@/, '').toLowerCase()}
    then timestamptz '2200-01-01' else ${createdAt} end`;
  const found = await db
    .select({
      id,
      handle,
      displayName,
      email,
      phone,
      status,
      shopId: sellerAccounts.id,
      createdAt,
      microseconds: microsecondsOf(joinedAt),
    })
    .from(users)
    .leftJoin(sellerAccounts, ownShop)
    .where(and(isWanted, comesAfter(joinedAt, id, after)))
    .orderBy(desc(joinedAt), desc(id))
    .limit(limit + 1);
  const { rows, next } = cutPage(found, limit, (row) => row);
  const [total] = await db
    .select({ count: count() })
    .from(users)
    .leftJoin(sellerAccounts, ownShop)
    .where(isWanted);
  const open = rows.flatMap((row) =>
    row.shopId !== null && row.status === 'active' ? [row.shopId] : [],
  );
  const forSale = await countForSale(db, open);
  return {
    people: rows.map(({ id: _id, microseconds: _microseconds, shopId, ...person }) => ({
      ...person,
      hasShop: shopId !== null,
      cardsForSale: forSale.get(shopId) ?? 0,
    })),
    count: total?.count ?? 0,
    next,
  };
}

/** By the id of the shop. One question for all of them. */
async function countForSale(db: Reader, shopIds: string[]): Promise<Map<string | null, number>> {
  if (shopIds.length === 0) return new Map();
  const { sellerId } = listings;
  const rows = await db
    .select({ sellerId, count: count() })
    .from(listings)
    .where(inArray(sellerId, shopIds))
    .groupBy(sellerId);
  return new Map(rows.map((row) => [row.sellerId, row.count]));
}
