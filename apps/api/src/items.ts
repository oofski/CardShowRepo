import { randomUUID } from 'node:crypto';

import { businessConfig, type PlanId } from '@app/config';
import {
  auditLog,
  cards,
  certLookups,
  closeOffers,
  type Database,
  isInShownCollection,
  items,
  itemWatchers,
  type JobSender,
  lockItem,
  lockItems,
  notices,
  offers,
  saleStateNow,
  sealedProducts,
  sellerAccounts,
  type Transaction,
  users,
  writeAudit,
} from '@app/db';
import {
  cleanGrade,
  COUNTED_SALE_STATES,
  type ListingDenial,
  listingDenial,
  noticeAfter,
  publicationsLeft,
  type VerificationLevel,
  type Visibility,
  visibilityDenial,
} from '@app/domain';
import type { PaymentProvider, PhotoStorage, ProviderUnavailableError } from '@app/providers';
import {
  and,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyRequest } from 'fastify';

import { actsFor } from './access.ts';
import type { Membership } from './accounts.ts';
import { type Author, findCatalogConflicts, inChunks, shareProducts } from './catalog.ts';
import { refuseFull } from './collection-room.ts';
import { closeMistakenOffers, closeUnfitOffers, describeItems } from './deals.ts';
import { HttpError, type Problem } from './errors.ts';
import { idFor } from './ids.ts';
import { isRemovalNotice } from './notices.ts';
import { comesAfter, cutPage, microsecondsOf } from './pages.ts';
import { itemsWithFront, loadPhotos, type PhotoView, removePhotoFiles } from './photos.ts';
import {
  cleanProduct,
  PRODUCT_FIELDS,
  type ProductInput,
  refuse,
  resolveProduct,
} from './products.ts';

type Reader = Pick<Database, 'select'>;
export type ItemRow = typeof items.$inferSelect;

export interface TermsInput {
  /** null = "Ask me" */
  priceCents?: number | null | undefined;
  costCents?: number | null | undefined;
  ships?: boolean | undefined;
}

/** What a change of an item needs besides the tables. */
export interface ItemDependencies {
  jobs: JobSender;
  payments: Pick<PaymentProvider, 'isOn'>;
}

/**
 * Adds one item, always private (LIST-2). A phone that was offline can send the same item again with the
 * same id of its own: then nothing is added, and isNew is false.
 */
export async function addItem(
  tx: Transaction,
  author: Author,
  input: ProductInput &
    TermsInput & { ships: boolean; inCollection?: true; clientId?: string | undefined },
): Promise<{ itemId: string; isNew: boolean }> {
  const { sellerId } = author;
  const id = input.clientId === undefined ? randomUUID() : idFor(sellerId, input.clientId);
  if ((await tx.$count(items, eq(items.id, id))) > 0) return { itemId: id, isNew: false };
  await lockSeller(tx, sellerId); // publishing can move a card to the catalog for everyone meanwhile
  if (input.inCollection) await refuseFull(tx, sellerId);
  const problems: Problem[] = [];
  const product = cleanProduct(input, problems);
  refuse(problems);
  if (input.inCollection) {
    refuseRemovedSlab({ ...product.copy, removedAt: null }, await findRemovedSlabs(tx, sellerId));
  }
  const added = await tx
    .insert(items)
    .values({
      id,
      sellerId,
      ...product.copy,
      ...(await resolveProduct(tx, product, author)),
      priceCents: input.priceCents ?? null,
      costCents: input.costCents ?? null,
      ships: input.ships,
      ...(input.inCollection && { inCollectionSince: sql`now()` }),
    })
    .onConflictDoNothing({ target: items.id }) // the same request at the same moment
    .returning({ id: items.id });
  return { itemId: id, isNew: added.length === 1 };
}

/** Adds many items at once, in the order of the file. The caller has cleaned them. */
export async function insertItems(
  tx: Transaction,
  rows: readonly Omit<typeof items.$inferInsert, 'createdAt'>[],
): Promise<void> {
  let position = 0;
  for (const chunk of inChunks(rows)) {
    await tx.insert(items).values(
      chunk.map((row) => ({
        ...row,
        // The newest item comes first in a list, so each next row is a little older. A phone only knows milliseconds.
        createdAt: sql<Date>`now() - make_interval(secs => ${position++} * 0.001)`,
      })),
    );
  }
}

interface Seller {
  id: string;
  /** false = it only keeps the collection of somebody. */
  isShop: boolean;
  plan: PlanId;
  ownerLevel: VerificationLevel;
}

/** Makes changes to what a seller publishes wait for each other, so that the plan limit holds. */
export async function lockSeller(tx: Transaction, sellerId: string): Promise<Seller> {
  const [seller] = await tx
    .select({
      isShop: sellerAccounts.isShop,
      plan: sellerAccounts.plan,
      ownerUserId: sellerAccounts.ownerUserId,
    })
    .from(sellerAccounts)
    .where(eq(sellerAccounts.id, sellerId))
    .for('no key update');
  if (seller === undefined) throw new Error('There is no such seller');
  const [owner] = await tx
    .select({ level: users.verificationLevel })
    .from(users)
    .where(eq(users.id, seller.ownerUserId));
  const { isShop, plan } = seller;
  return { id: sellerId, isShop, plan, ownerLevel: owner?.level ?? 0 };
}

/** The caller holds the seller, so nobody else publishes meanwhile. */
async function countPublicationsLeft(tx: Transaction, seller: Seller): Promise<number> {
  const limit = businessConfig.plans[seller.plan].publishedItemLimit;
  if (limit === null) return publicationsLeft(null, 0);
  const published = await tx.$count(
    items,
    and(
      eq(items.sellerId, seller.id),
      ne(items.visibility, 'private'),
      inArray(items.saleState, [...COUNTED_SALE_STATES]),
    ),
  );
  return publicationsLeft(limit, published);
}

const isIdentified = (item: ItemRow) =>
  (item.cardId !== null || item.sealedProductId !== null) &&
  (item.grader === null || item.grade !== null);

type Refusal = ListingDenial | 'plan_limit' | 'catalog_conflict';
const DENIALS: Record<Refusal | 'has_offers' | 'not_a_shop', string> = {
  not_available: 'This item is reserved or sold',
  removed:
    'We have taken this item down, or another one with this certificate. You can answer our message about it',
  not_identified: 'First say which card this is. A graded one also needs its grade',
  payments_off: 'Nothing can be sold online at the moment. Switch off shipping',
  photo_required: 'An item that you ship needs a photo of the front',
  payouts_required: 'To sell online, first finish the ID and payout check',
  catalog_conflict: 'The catalog has something else under this number. Open the item to choose',
  plan_limit: 'Your plan does not allow more published items',
  has_offers: 'Someone has made an offer for this item. Take it down instead',
  not_a_shop: 'Open your shop first. It is free, and your cards stay as they are',
};
const denied = (reason: keyof typeof DENIALS, becauseOf?: string) => {
  const details = becauseOf === undefined ? undefined : [{ path: '/itemId', issue: becauseOf }];
  return new HttpError(409, reason, DENIALS[reason], details);
};

export interface BulkResult {
  done: string[];
  refused: {
    itemId: string;
    reason: Refusal | 'not_found';
    removedItemId?: string | undefined;
  }[];
}

const slabKey = (grader: unknown, certNumber: unknown) => `${String(grader)} ${String(certNumber)}`;

/**
 * The slabs of a seller that an admin has taken down: as they are now, and as they were then. The seller could add the
 * same one again as another item, and give the first one another number. The caller holds the seller, and so does
 * whoever takes an item down. isInShownCollection() has the same rule for what is in a collection already.
 *
 * @returns the item that is down by the key of its slab
 */
async function findRemovedSlabs(tx: Transaction, sellerId: string): Promise<Map<string, string>> {
  const removed = await tx
    .select({ item: items, removal: auditLog.after })
    .from(sellerAccounts)
    .innerJoin(notices, and(eq(notices.userId, sellerAccounts.ownerUserId), isRemovalNotice))
    .innerJoin(items, eq(items.id, notices.itemId))
    .innerJoin(
      auditLog,
      and(
        eq(auditLog.entity, 'item'),
        eq(auditLog.entityId, items.id),
        eq(auditLog.action, 'item.removed'),
      ),
    )
    .where(eq(sellerAccounts.id, sellerId));
  const slabs = new Map<string, string>();
  for (const { item, removal } of removed) {
    for (const { grader, certNumber } of [item, removal ?? {}]) {
      if (certNumber) slabs.set(slabKey(grader, certNumber), item.id);
    }
  }
  return slabs;
}

/** The other item that keeps this one down. undefined when it is down itself, and says why. */
const findOtherRemoved = (
  item: Pick<ItemRow, 'grader' | 'certNumber' | 'removedAt'>,
  removedSlabs: ReadonlyMap<string, string>,
) =>
  item.removedAt === null ? removedSlabs.get(slabKey(item.grader, item.certNumber)) : undefined;

/** For a collection, which everybody can see at any time, so also while it is hidden. */
function refuseRemovedSlab(...slab: Parameters<typeof findOtherRemoved>): void {
  const other = findOtherRemoved(...slab);
  if (other !== undefined) throw denied('removed', other);
}

/**
 * Publishes or takes down many items (LIST-3). Each item is decided on its own, in the order given, so
 * one without a photo does not stop the rest. When the plan is full, the remaining ones are refused.
 */
export async function setVisibility(
  tx: Transaction,
  { jobs, payments }: ItemDependencies,
  { sellerId, userId }: Author,
  itemIds: readonly string[],
  visibility: Visibility,
): Promise<BulkResult> {
  const seller = await lockSeller(tx, sellerId);
  if (!seller.isShop && visibility !== 'private') throw denied('not_a_shop');
  const rows = await lockItems(
    tx,
    and(eq(items.sellerId, sellerId), inArray(items.id, [...itemIds])),
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  let left = await countPublicationsLeft(tx, seller);
  const fronts = await itemsWithFront(tx, itemIds);
  const removedSlabs = await findRemovedSlabs(tx, sellerId);
  const conflicts =
    visibility === 'private' ? new Map() : await findCatalogConflicts(tx, sellerId, rows);

  const result: BulkResult = { done: [], refused: [] };
  const changed: ItemRow[] = [];
  for (const itemId of itemIds) {
    const item = byId.get(itemId);
    if (item === undefined) {
      result.refused.push({ itemId, reason: 'not_found' });
      continue;
    }
    if (item.visibility === visibility) {
      result.done.push(itemId);
      continue;
    }
    const facts = factsOf(item, seller, fronts.has(itemId), removedSlabs, payments);
    const denial = visibilityDenial(facts, visibility);
    const isNewlyPublished = item.visibility === 'private';
    if (denial !== undefined) {
      const removedItemId = denial === 'removed' ? findOtherRemoved(item, removedSlabs) : undefined;
      result.refused.push({ itemId, reason: denial, removedItemId });
    } else if (conflicts.has(itemId)) result.refused.push({ itemId, reason: 'catalog_conflict' });
    else if (isNewlyPublished && left < 1) result.refused.push({ itemId, reason: 'plan_limit' });
    else {
      if (isNewlyPublished) left -= 1;
      changed.push(item);
      result.done.push(itemId);
    }
  }
  if (changed.length === 0) return result;
  if (visibility !== 'private') await shareProducts(tx, sellerId, changed);
  await tx
    .update(items)
    .set({ visibility, version: sql`${items.version} + 1` })
    .where(
      inArray(
        items.id,
        changed.map((item) => item.id),
      ),
    );
  await closeUnfitOffers(
    tx,
    userId,
    changed.map((item) => item.id),
  );
  await writeAudit(
    tx,
    changed.map((item) => ({
      actorId: userId,
      action: 'item.visibility_changed',
      entity: 'item' as const,
      entityId: item.id,
      before: { visibility: item.visibility },
      after: { visibility },
    })),
  );
  if (visibility !== 'private') {
    await jobs.send(tx, 'listings.changed', { itemIds: changed.map((item) => item.id) });
  }
  return result;
}

function factsOf(
  item: ItemRow,
  seller: Seller,
  hasFrontPhoto: boolean,
  removedSlabs: ReadonlyMap<string, string>,
  payments: ItemDependencies['payments'],
) {
  return {
    saleState: item.saleState,
    isRemoved: item.removedAt !== null || findOtherRemoved(item, removedSlabs) !== undefined,
    isIdentified: isIdentified(item),
    ships: item.ships,
    hasFrontPhoto,
    sellerLevel: seller.ownerLevel,
    paymentsOn: payments.isOn,
  };
}

export type ItemChange = ProductInput &
  TermsInput & {
    version: number;
    visibility?: Visibility | undefined;
    inCollection?: boolean | undefined;
  };

/** Changes an item. The version says which state the person has seen. */
export async function changeItem(
  tx: Transaction,
  { jobs, payments }: ItemDependencies,
  author: Author,
  itemId: string,
  { version, visibility, ...change }: ItemChange,
): Promise<void> {
  const { sellerId, userId } = author;
  const seller = await lockSeller(tx, sellerId);
  const copies = await lockCopies(tx, sellerId, itemId, change);
  const item = copies.find((copy) => copy.id === itemId);
  if (item === undefined) throw noSuchItem();
  if (item.version !== version) {
    throw new HttpError(
      409,
      'version_conflict',
      'Someone else has changed this item. Load it again',
    );
  }
  const { costCents, inCollection, ...rest } = change;
  const isTakenOut = inCollection === false && item.inCollectionSince !== null;
  if (isTakenOut && !seller.isShop && (await tx.$count(offers, eq(offers.itemId, itemId))) === 0) {
    // It would be in no list any more, because only a shop has an inventory. One with an offer cannot be deleted, so
    // its owner can take it out: both sides still find the offer and what they have written.
    throw new HttpError(
      409,
      'not_a_shop',
      'Without a shop a card is only in the collection. Delete it instead',
    );
  }
  const isNewInCollection = inCollection === true && item.inCollectionSince === null;
  if (isNewInCollection) await refuseFull(tx, sellerId);
  const isSold = item.saleState !== 'available';
  const changesMore =
    visibility !== undefined || Object.values(rest).some((value) => value !== undefined);
  // What it cost can still be filled in, and what the owner shows in their collection has nothing to do with the sale.
  if (isSold && changesMore) throw denied('not_available');

  const before = await describeItems(
    tx,
    copies.map((copy) => copy.id),
  );
  const updated: ItemRow = {
    ...item,
    ...(await changedProduct(tx, item, change, author)),
    ...(change.priceCents === undefined ? {} : { priceCents: change.priceCents }),
    ...(costCents === undefined ? {} : { costCents }),
    ...(change.ships === undefined ? {} : { ships: change.ships }),
    ...(visibility === undefined ? {} : { visibility }),
    ...(isNewInCollection && { inCollectionSince: new Date() }),
    ...(inCollection === false && { inCollectionSince: null }),
  };
  if (updated.visibility !== 'private' && !seller.isShop) throw denied('not_a_shop');
  const removedSlabs = await findRemovedSlabs(tx, sellerId);
  const isOtherSlab =
    slabKey(updated.grader, updated.certNumber) !== slabKey(item.grader, item.certNumber);
  if (updated.inCollectionSince !== null && (isNewInCollection || isOtherSlab)) {
    refuseRemovedSlab(updated, removedSlabs);
  }
  if (changesMore) {
    // Also when only the shipping changes: a listed item must keep what its visibility needs.
    const fronts = await itemsWithFront(tx, [itemId]);
    const facts = factsOf(updated, seller, fronts.has(itemId), removedSlabs, payments);
    const denial = listingDenial(facts, updated.visibility);
    // Both can come while an item is live. It is not sold online then, and its price can still change.
    const canCome = denial === 'payouts_required' || denial === 'payments_off';
    const sellsAnew = updated.visibility !== item.visibility || updated.ships !== item.ships;
    if (denial !== undefined && (!canCome || sellsAnew)) {
      const other = denial === 'removed' ? findOtherRemoved(updated, removedSlabs) : undefined;
      throw denied(denial, other);
    }
  }
  const isPublished = updated.visibility !== 'private';
  if (isPublished) {
    refuse((await findCatalogConflicts(tx, sellerId, [updated])).get(itemId) ?? []);
  }
  const isNewlyPublished = item.visibility === 'private' && isPublished;
  if (isNewlyPublished && (await countPublicationsLeft(tx, seller)) < 1) throw denied('plan_limit');

  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...columns } = updated;
  await tx
    .update(items)
    .set({ ...columns, version: item.version + 1 })
    .where(eq(items.id, itemId));
  if (isPublished) await shareProducts(tx, sellerId, [updated]);
  if (item.certNumber !== null && updated.certNumber !== item.certNumber) {
    // The same card in another slab. Whoever only adds the number has the same one.
    await closeOffers(tx, userId, eq(offers.itemId, itemId), 'item_changed');
  }
  if (changesMore) await closeMistakenOffers(tx, userId, before);
  if (changesMore || isTakenOut) await closeUnfitOffers(tx, userId, [itemId]);
  if (changesMore) {
    // The copies too: a correction makes all of them what somebody else looks for.
    const listed = copies.filter(({ id, ...copy }) =>
      id === itemId ? isPublished : copy.visibility !== 'private',
    );
    const itemIds = listed.map(({ id }) => id);
    if (itemIds.length > 0) await jobs.send(tx, 'listings.changed', { itemIds });
  }
  if (updated.visibility !== item.visibility) {
    await writeAudit(tx, {
      actorId: userId,
      action: 'item.visibility_changed',
      entity: 'item',
      entityId: itemId,
      before: { visibility: item.visibility },
      after: { visibility: updated.visibility },
    });
  }
}

/**
 * Locks an item for a change. All copies of what a seller has typed in have one text, so a correction makes
 * each of them something else, and whoever accepts an offer for one has to wait for it. All in one lock, in
 * the order that everyone uses.
 */
function lockCopies(
  tx: Transaction,
  sellerId: string,
  itemId: string,
  { card, sealedProduct }: ProductInput,
): Promise<ItemRow[]> {
  const isThis = eq(items.id, itemId);
  if (card === undefined && sealedProduct === undefined) return lockItems(tx, isThis);
  const isOfThis = (product: typeof items.cardId | typeof items.sealedProductId) =>
    sql`${product} = ${tx.select({ product }).from(items).where(isThis)}`;
  const isCopy = or(isOfThis(items.cardId), isOfThis(items.sealedProductId));
  return lockItems(tx, or(isThis, and(eq(items.sellerId, sellerId), isCopy)));
}

/** The columns that say what the item is, or nothing when the change does not mention them. */
async function changedProduct(
  tx: Transaction,
  item: ItemRow,
  change: ProductInput,
  author: Author,
): Promise<Partial<ItemRow>> {
  const namesProduct = PRODUCT_FIELDS.some((field) => change[field] !== undefined);
  if (!namesProduct && change.slab === undefined && change.serial === undefined) return {};
  // What the change leaves out stays as it is, except that a card can become a box and the reverse.
  const kept: ProductInput = {
    ...(namesProduct
      ? {}
      : { cardId: item.cardId ?? undefined, sealedProductId: item.sealedProductId ?? undefined }),
    slab:
      item.grader === null
        ? null
        : {
            grader: item.grader,
            certNumber: item.certNumber ?? undefined,
            grade: item.grade ?? undefined,
          },
    serial: item.serial,
  };
  const given = Object.fromEntries(
    Object.entries(change).filter(([, value]) => value !== undefined),
  );
  const whole: ProductInput = { ...kept, ...given };
  const problems: Problem[] = [];
  const product = cleanProduct(whole, problems);
  refuse(problems);
  return { ...product.copy, ...(await resolveProduct(tx, product, author, item)) };
}

/** Deletes an item that is not reserved or sold. */
export async function deleteItem(
  tx: Transaction,
  jobs: JobSender,
  userId: string,
  itemId: string,
): Promise<void> {
  const item = await lockItem(tx, itemId);
  if (item === undefined) throw noSuchItem();
  if (item.saleState !== 'available') throw denied('not_available');
  if (item.removedAt !== null) throw denied('removed'); // or our message would be about nothing
  // The buyer must still find what they offered, and what was said about it.
  if ((await tx.$count(offers, eq(offers.itemId, itemId))) > 0) throw denied('has_offers');
  await removePhotoFiles(tx, jobs, itemId);
  await tx.delete(items).where(eq(items.id, itemId));
  const { sellerId, cardId, sealedProductId, grader, certNumber, visibility } = item;
  await writeAudit(tx, {
    actorId: userId,
    action: 'item.deleted',
    entity: 'item',
    entityId: itemId,
    before: { sellerId, cardId, sealedProductId, grader, certNumber, visibility },
  });
}

export function noSuchItem(): HttpError {
  return new HttpError(404, 'not_found', 'There is no such item');
}

/** For whom the caller works on this item. Someone else's item looks like one that does not exist. */
export async function membershipForItem(
  db: Reader,
  req: FastifyRequest,
  itemId: string,
): Promise<Membership> {
  const [item] = await db
    .select({ sellerId: items.sellerId })
    .from(items)
    .where(eq(items.id, itemId));
  const membership = actsFor(req).find((one) => one.sellerId === item?.sellerId);
  if (membership === undefined) throw noSuchItem();
  return membership;
}

const otherItems = alias(items, 'other_items');

/**
 * The same certificate on another item. Never tells about a private item of someone else, nor about one that somebody
 * without a shop has taken out of their collection: it is in none of their lists.
 */
const hasDuplicateCert = sql<boolean>`exists (
  select 1 from ${items} other_items
  where ${otherItems.grader} = ${items.grader} and ${otherItems.certNumber} = ${items.certNumber}
    and ${otherItems.id} <> ${items.id}
    and ${otherItems.saleState} in ('available', 'reserved')
    and (${otherItems.visibility} <> 'private' or (${otherItems.sellerId} = ${items.sellerId}
      and (${otherItems.inCollectionSince} is not null or exists (
        select from app.seller_accounts shop where shop.id = ${otherItems.sellerId} and shop.is_shop))))
)`;

/** The offer of whoever has a card that was only shown, once its owner has said so (D57). A sale says that by itself. */
const handedOverOfferId = sql<string | null>`case when ${items.saleState} = 'completed' then (
  select hold.offer_id from app.reservations hold join app.offers agreed on agreed.id = hold.offer_id
  where hold.item_id = ${items.id} and hold.release_reason = 'sold' and agreed.in_collection
    and not exists (select from app.sales sold where sold.item_id = hold.item_id
      and sold.state not in ('refunded', 'cancelled'))) end`;

export const ITEM_FLAGS = [
  'duplicate_cert',
  'cert_not_found',
  'cert_inactive',
  'grade_differs',
  'photo_differs',
] as const;
type ItemFlag = (typeof ITEM_FLAGS)[number];

function flagsOf(
  { grader, grade }: Pick<ItemRow, 'grader' | 'grade'>,
  lookup: typeof certLookups.$inferSelect | null,
  isDuplicate: boolean,
): ItemFlag[] {
  const flags: ItemFlag[] = isDuplicate ? ['duplicate_cert'] : [];
  if (lookup?.status === 'not_found') flags.push('cert_not_found');
  if (lookup?.status === 'inactive') flags.push('cert_inactive');
  // Only when we can read the grade of the grader. It can use words that we do not know.
  const known = grader === null ? undefined : cleanGrade(grader, lookup?.record?.['grade'] ?? '');
  if (known !== undefined && grade !== null && known !== grade) flags.push('grade_differs');
  return flags;
}

/** Items as the seller sees them. Costs are for the owner only (SELL-1, Q17). */
async function loadItems(db: Reader, where: SQL | undefined, isOwner: boolean, limit: number) {
  const rows = await db
    .select({
      item: { ...getTableColumns(items), saleState: saleStateNow },
      card: cards,
      sealedProduct: sealedProducts,
      isShownInCollection: isInShownCollection(),
      hasDuplicateCert,
      handedOverOfferId,
      lookup: certLookups,
      notice: notices,
      watchers: itemWatchers.people,
      microseconds: microsecondsOf(items.createdAt),
    })
    .from(items)
    .leftJoin(cards, eq(cards.id, items.cardId))
    .leftJoin(sealedProducts, eq(sealedProducts.id, items.sealedProductId))
    .leftJoin(
      certLookups,
      and(eq(certLookups.grader, items.grader), eq(certLookups.certNumber, items.certNumber)),
    )
    .leftJoin(notices, and(eq(notices.itemId, items.id), isRemovalNotice))
    .leftJoin(itemWatchers, eq(itemWatchers.itemId, items.id))
    .where(where)
    .orderBy(sql`${items.createdAt} desc`, sql`${items.id} desc`)
    .limit(limit);
  return rows.map(
    ({
      item: { costCents, inCollectionSince, collectionOffersOffAt, ...item },
      card,
      sealedProduct,
      ...row
    }) => ({
      ...item,
      inCollection: inCollectionSince !== null,
      isShownInCollection: row.isShownInCollection,
      takesCollectionOffers: collectionOffersOffAt === null,
      handedOverOfferId: row.handedOverOfferId,
      ...(isOwner ? { costCents } : {}),
      card,
      sealedProduct,
      slab:
        item.grader === null
          ? null
          : {
              grader: item.grader,
              certNumber: item.certNumber,
              grade: item.grade,
              check: row.lookup?.status ?? ('not_checked' as const),
            },
      flags: flagsOf(item, row.lookup, row.hasDuplicateCert),
      removal: removalOf(item, row.notice, isOwner),
      ...(row.watchers !== null && { watchers: row.watchers }),
      microseconds: row.microseconds,
    }),
  );
}

/** Staff read why, and only the owner answers: the notice is theirs. */
function removalOf(
  { removedAt }: Pick<ItemRow, 'removedAt'>,
  notice: typeof notices.$inferSelect | null,
  isOwner: boolean,
) {
  if (removedAt === null || notice === null) return null;
  const { id: noticeId, reason, note, status } = notice;
  const canAnswer = isOwner && noticeAfter(status, 'answered') !== undefined;
  return { noticeId, reason, note, at: removedAt, canAnswer };
}

export type ItemView = Awaited<ReturnType<typeof loadItems>>[number];

export async function loadItem(db: Reader, itemId: string, isOwner: boolean): Promise<ItemView> {
  const [item] = await loadItems(db, eq(items.id, itemId), isOwner, 1);
  if (item === undefined) throw noSuchItem();
  return item;
}

/** Adds the photos to items that were loaded. */
export async function withPhotos(
  db: Reader,
  storage: PhotoStorage,
  views: readonly ItemView[],
  onUnavailable: (error: ProviderUnavailableError) => void,
): Promise<(ItemView & { photos: PhotoView[] })[]> {
  const itemIds = views.map((view) => view.id);
  const all = await loadPhotos(db, storage, { itemIds }, onUnavailable);
  return views.map((view) => {
    const photos = all.filter((photo) => photo.itemId === view.id);
    const differs = photos.some((photo) => photo.certCheck === 'differs');
    return {
      ...view,
      flags: differs ? [...view.flags, 'photo_differs' as const] : view.flags,
      photos,
    };
  });
}

export interface ItemFilter {
  sellerId: string;
  visibility?: Visibility | undefined;
  isSold?: boolean | undefined;
  inCollection?: boolean | undefined;
  after?: string | undefined;
  limit: number;
}

/** A page of the inventory, newest first. */
export async function listItems(
  db: Reader,
  { sellerId, visibility, isSold, inCollection, after, limit }: ItemFilter,
  isOwner: boolean,
): Promise<{ items: ItemView[]; next: string | null }> {
  const page = await loadItems(
    db,
    and(
      eq(items.sellerId, sellerId),
      visibility === undefined ? undefined : eq(items.visibility, visibility),
      isSold === undefined
        ? undefined
        : (isSold ? notInArray : inArray)(items.saleState, [...COUNTED_SALE_STATES]),
      inCollection === undefined
        ? undefined
        : (inCollection ? isNotNull : isNull)(items.inCollectionSince),
      comesAfter(items.createdAt, items.id, after),
    ),
    isOwner,
    limit + 1,
  );
  const { rows, next } = cutPage(page, limit, (item) => item);
  return { items: rows, next };
}
