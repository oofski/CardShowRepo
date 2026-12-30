import {
  auditLog,
  cards,
  type Database,
  isInShownCollection,
  items,
  notices,
  ratings,
  reports,
  sales,
  sealedProducts,
  sellerAccounts,
  users,
} from '@app/db';
import {
  cleanCertNumber,
  DEAL_SIDES,
  type Grader,
  GRADERS,
  PHOTO_KINDS,
  REPORT_REASONS,
  SALE_STATES,
  VISIBILITIES,
} from '@app/domain';
import { and, asc, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { describeBox, describeCard } from './catalog.ts';
import type { ViewDependencies } from './deal-views.ts';
import { describeItems, loadTitle } from './deals.ts';
import { cardSchema, centsSchema, idSchema, sealedProductSchema } from './fields.ts';
import { type ItemView, ITEM_FLAGS, loadItem, noSuchItem, withPhotos } from './items.ts';
import { adminPerson, adminPersonSchema, findListedItem, noSuchRating } from './moderation.ts';
import { isRemovalNotice } from './notices.ts';
import { findShownCard } from './public-collections.ts';
import { cutSchema } from './photo-links.ts';
import { CERT_CHECKS, type PhotoView } from './photos.ts';

type Reader = Pick<Database, 'select' | '$count'>;

const sameCertSchema = z
  .object({
    id: idSchema,
    title: z.string().nullable(),
    seller: adminPersonSchema,
    firstListedAt: z.date().nullable(),
  })
  .meta({ id: 'SameCertificate' });
export const sameCertsSchema = z
  .array(sameCertSchema)
  .describe(
    'What is published, or shown in a collection, with the same certificate or with a number that a photo shows',
  );

const removalSchema = z
  .object({
    noticeId: idSchema.describe(
      'Withdraw it to put this back: POST /admin/notices/{noticeId}/decision',
    ),
    reason: z.enum(REPORT_REASONS),
    note: z.string(),
    at: z.date(),
  })
  .nullable()
  .describe('null = nobody has taken it down');

/** What everyone sees or saw of an item, and what an admin needs to decide. Never what it cost. */
export const adminItemSchema = z
  .object({
    id: idSchema,
    title: z.string().nullable(),
    owner: adminPersonSchema.describe('The owner of the seller account'),
    card: cardSchema.nullable(),
    sealedProduct: sealedProductSchema.nullable(),
    slab: z
      .object({
        grader: z.enum(GRADERS),
        certNumber: z.string().nullable(),
        grade: z.string().nullable(),
      })
      .nullable(),
    serial: z.string().nullable(),
    priceCents: centsSchema
      .nullable()
      .describe('Only with visibility next_show and live. null there = "Ask me"'),
    currency: z.literal('USD'),
    ships: z.boolean(),
    visibility: z.enum(VISIBILITIES),
    saleState: z.enum(SALE_STATES),
    firstListedAt: z.date().nullable(),
    isInCollection: z
      .boolean()
      .describe('Everybody sees it in the collection of its owner now, also when it is private'),
    removal: removalSchema,
    flags: z.array(z.enum(ITEM_FLAGS).exclude(['duplicate_cert'])),
    photos: z.array(
      z.object({
        id: idSchema,
        kind: z.enum(PHOTO_KINDS),
        large: z.string(),
        thumbnail: z.string(),
        cut: cutSchema,
        certCheck: z.enum(CERT_CHECKS).nullable(),
      }),
    ),
    sameCert: sameCertsSchema,
    saleId: idSchema.nullable().describe('Its last sale, to find it in the database'),
    earlierReports: z.int().describe('How many people have reported it so far, open ones too'),
  })
  .meta({ id: 'AdminItem' });

/** An item for an admin. One that was never public is as unknown as one that does not exist. */
export async function loadAdminItem(
  { db, storage, onUnavailable }: Omit<ViewDependencies, 'db'> & { db: Reader },
  itemId: string,
): Promise<z.input<typeof adminItemSchema>> {
  const listed = await findListedItem(db, itemId);
  if (listed === undefined) throw noSuchItem();
  const loaded = await loadItem(db, itemId, false);
  const [item] = await withPhotos(db, storage, [loaded], onUnavailable);
  if (item === undefined) throw noSuchItem();
  const seen = await readSeen(db, item);
  const [owner] = await db.select(adminPerson).from(users).where(eq(users.id, listed.personId));
  if (owner === undefined) throw new Error('An item without an owner');
  const [sale] = await db
    .select({ id: sales.id })
    .from(sales)
    .where(eq(sales.itemId, itemId))
    .orderBy(desc(sales.createdAt))
    .limit(1);
  const isAboutIt = and(eq(reports.subject, 'item'), eq(reports.subjectId, itemId));
  return {
    ...item,
    ...seen,
    isInCollection: (await findShownCard(db, itemId)) !== undefined,
    owner,
    priceCents: ['next_show', 'live'].includes(item.visibility) ? item.priceCents : null,
    // Another item with this number can be a private one, and then nobody is told (D34).
    flags: seen.flags.filter((flag) => flag !== 'duplicate_cert'),
    // Without the original, which shows what is around the slab, such as a home.
    photos: seen.photos.flatMap(({ id, kind, links, cut, certCheck }) =>
      links === null
        ? []
        : { id, kind, large: links.large, thumbnail: links.thumbnail, cut, certCheck },
    ),
    sameCert: await findSameCerts(db, itemId, seen),
    saleId: sale?.id ?? null,
    earlierReports: await db.$count(reports, isAboutIt),
  };
}

type Item = ItemView & { photos: PhotoView[] };
type Seen = Pick<Item, 'card' | 'sealedProduct' | 'serial' | 'flags' | 'photos'> & {
  title: string | null;
  slab: Pick<NonNullable<Item['slab']>, 'grader' | 'certNumber' | 'grade'> | null;
};
const NOTHING: Seen = {
  title: null,
  card: null,
  sealedProduct: null,
  slab: null,
  serial: null,
  flags: [],
  photos: [],
};

/** What everyone sees of an item, or saw when it was taken down. Nobody has seen what its seller does in private. */
async function readSeen(db: Reader, item: Item): Promise<Seen> {
  if (item.visibility !== 'private') {
    return { ...item, title: (await loadTitle(db, item.id)) ?? null };
  }
  if ((await findShownCard(db, item.id)) !== undefined) {
    return { ...item, ...inCollection(item), title: (await loadTitle(db, item.id)) ?? null };
  }
  const down = await findTakenDown(db, item.id);
  if (down === undefined) return NOTHING;
  const wasShown = down.wasInCollection && down.visibility === 'private';
  if (down.visibility === 'private' && !wasShown) return NOTHING;
  const { title, description, card, sealedProduct, serial, grader, certNumber, grade } = down;
  const isAsThen = (text: string) => description?.startsWith(text) === true;
  const seen = {
    title,
    // Its seller can have corrected the text since, when nobody else has this card.
    card: card !== null && isAsThen(describeCard(card)) ? card : null,
    sealedProduct:
      sealedProduct !== null && isAsThen(describeBox(sealedProduct)) ? sealedProduct : null,
    serial,
    slab: grader === null ? null : { grader, certNumber, grade },
  };
  const photos = item.photos.filter(({ createdAt }) => createdAt <= down.at);
  if (wasShown) return { ...seen, ...inCollection({ slab: seen.slab, photos }) };
  const isSameSlab =
    grader === item.grader && certNumber === item.certNumber && grade === item.grade;
  if (isSameSlab) return { ...seen, photos, flags: item.flags };
  // The checks are about the slab that it is now.
  return { ...seen, photos: photos.map((photo) => ({ ...photo, certCheck: null })), flags: [] };
}

/** In a collection nobody sees the number of a slab, what we noticed about it, or another photo than these two. */
const inCollection = ({ slab, photos }: Pick<Seen, 'slab' | 'photos'>) => ({
  slab: slab && { ...slab, certNumber: null },
  photos: photos
    .filter(({ kind }) => kind !== 'other')
    .map((photo) => ({ ...photo, certCheck: null })),
  flags: [],
});

/** What an item was when it was taken down. Its owner can have made another card of it since. */
async function findTakenDown(db: Reader, itemId: string) {
  const { entity, entityId, action, before, after, createdAt } = auditLog;
  const [found] = await db
    .select({
      at: createdAt,
      visibility: sql<string>`${before} ->> 'visibility'`,
      wasInCollection: sql<boolean>`${before} ->> 'inCollection' is not distinct from 'true'`,
      title: notices.about,
      // Before names got another order for people (D45), the title had these words.
      description: sql<string | null>`coalesce(${after} ->> 'description', ${notices.about})`,
      card: cards,
      sealedProduct: sealedProducts,
      serial: sql<string | null>`${after} ->> 'serial'`,
      grader: sql<Grader | null>`${after} ->> 'grader'`,
      certNumber: sql<string | null>`${after} ->> 'certNumber'`,
      grade: sql<string | null>`${after} ->> 'grade'`,
    })
    .from(auditLog)
    .innerJoin(notices, and(eq(notices.itemId, entityId), isRemovalNotice))
    .leftJoin(cards, sql`${cards.id} = (${after} ->> 'cardId')::uuid`)
    .leftJoin(sealedProducts, sql`${sealedProducts.id} = (${after} ->> 'sealedProductId')::uuid`)
    .where(and(eq(entity, 'item'), eq(entityId, itemId), eq(action, 'item.removed')))
    .orderBy(desc(createdAt))
    .limit(1);
  return found;
}

/** Published items with the number of this one, or with one that was read in its photos: a copied photo has it. */
async function findSameCerts(
  db: Reader,
  id: string,
  { slab, photos }: Pick<Seen, 'slab' | 'photos'>,
): Promise<z.input<typeof sameCertsSchema>> {
  const seen = photos.flatMap(({ checks }) => checks?.numbers ?? []);
  const slabs = [
    { grader: slab?.grader, certNumber: slab?.certNumber ?? undefined },
    ...seen.map(({ grader, number }) => {
      const by = grader ?? slab?.grader;
      return { grader: by, certNumber: by && cleanCertNumber(by, number) };
    }),
  ].flatMap(({ grader, certNumber }) =>
    grader === undefined || certNumber === undefined ? [] : { grader, certNumber },
  );
  if (slabs.length === 0) return [];
  const isOne = slabs.map(({ grader, certNumber }) =>
    and(eq(items.grader, grader), eq(items.certNumber, certNumber)),
  );
  const found = await db
    .select({ id: items.id, seller: adminPerson, firstListedAt: items.firstListedAt })
    .from(items)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(
      and(
        or(...isOne),
        ne(items.id, id),
        or(sql`app.is_listed(${items.visibility}, ${items.saleState})`, isInShownCollection()),
        eq(users.status, 'active'),
      ),
    )
    .orderBy(asc(items.firstListedAt));
  const known = await describeItems(
    db,
    found.map((one) => one.id),
  );
  return found.map((one) => ({ ...one, title: known.get(one.id)?.title ?? null }));
}

export const adminRatingSchema = z
  .object({
    id: idSchema,
    from: z.enum(DEAL_SIDES).describe('Which side of the sale wrote it'),
    about: adminPersonSchema,
    stars: z.int(),
    comment: z.string().nullable(),
    visibleAt: z.date(),
    removal: removalSchema,
  })
  .meta({ id: 'AdminRating' });
type AdminRating = z.input<typeof adminRatingSchema>;

/** By their ids. */
export async function loadAdminRatings(
  db: Reader,
  ratingIds: readonly string[],
): Promise<Map<string, AdminRating>> {
  const isItsRemoval = and(eq(notices.ratingId, ratings.id), ne(notices.status, 'withdrawn'));
  const rows = await db
    .select({ rating: ratings, about: adminPerson, notice: notices })
    .from(ratings)
    .innerJoin(users, eq(users.id, ratings.rateeId))
    .leftJoin(notices, isItsRemoval)
    .where(inArray(ratings.id, [...ratingIds]));
  return new Map(
    rows.map(({ rating, about, notice }) => {
      const { id, side: from, stars, comment, visibleAt, removedAt: at } = rating;
      const removal =
        notice === null || at === null
          ? null
          : { noticeId: notice.id, reason: notice.reason, note: notice.note, at };
      return [id, { id, from, about, stars, comment, visibleAt, removal }];
    }),
  );
}

export async function loadAdminRating(db: Reader, ratingId: string): Promise<AdminRating> {
  const rating = (await loadAdminRatings(db, [ratingId])).get(ratingId);
  if (rating === undefined) throw noSuchRating();
  return rating;
}
