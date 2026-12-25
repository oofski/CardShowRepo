import { businessConfig, type PlanId } from '@app/config';
import {
  cards,
  certLookups,
  type Database,
  items,
  type JobSender,
  sealedProducts,
  sellerAccounts,
  type Transaction,
  users,
} from '@app/db';
import {
  cleanGrade,
  cleanSerial,
  COUNTED_SALE_STATES,
  type Grader,
  cleanCertNumber,
  type ListingDenial,
  listingDenial,
  publicationsLeft,
  type VerificationLevel,
  type Visibility,
  visibilityDenial,
} from '@app/domain';
import type { PhotoStorage, ProviderUnavailableError } from '@app/providers';
import { and, asc, eq, getTableColumns, inArray, ne, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyRequest } from 'fastify';

import { accountOf } from './access.ts';
import type { Membership } from './accounts.ts';
import { writeAudit } from './audit.ts';
import {
  type CardInput,
  boxProblems,
  cleanCard,
  cleanSealedProduct,
  findOrCreateCards,
  findOrCreateSealedProducts,
  fromSeller,
  inChunks,
  playerProblems,
  type SealedProductInput,
} from './catalog.ts';
import { HttpError, type Problem } from './errors.ts';
import { itemsWithFront, loadPhotos, type PhotoView, removePhotoFiles } from './photos.ts';

type Reader = Pick<Database, 'select'>;
export type ItemRow = typeof items.$inferSelect;

/** What an item is. Exactly one of the first four, or a slab whose card is not known yet. */
export interface ProductInput {
  cardId?: string | undefined;
  card?: CardInput | undefined;
  sealedProductId?: string | undefined;
  sealedProduct?: SealedProductInput | undefined;
  slab?: SlabInput | null | undefined;
  serial?: string | null | undefined;
}
export interface SlabInput {
  grader: Grader;
  certNumber?: string | undefined;
  grade?: string | undefined;
}
export interface TermsInput {
  /** null = "Ask me" */
  priceCents?: number | null | undefined;
  costCents?: number | null | undefined;
  ships?: boolean | undefined;
}
export interface Author {
  sellerId: string;
  userId: string;
}

const PRODUCT_FIELDS = ['cardId', 'card', 'sealedProductId', 'sealedProduct'] as const;

/** What a request says about an item, in the form in which we store it. */
export interface CleanProduct {
  cardId?: string | undefined;
  card?: ReturnType<typeof cleanCard> | undefined;
  sealedProductId?: string | undefined;
  sealedProduct?: ReturnType<typeof cleanSealedProduct> | undefined;
  /** What belongs to this one copy. */
  copy: Pick<ItemRow, 'serial' | 'grader' | 'certNumber' | 'grade'>;
}

/** Adds what is wrong to problems. The result is only usable when nothing was added. */
export function cleanProduct(input: ProductInput, problems: Problem[]): CleanProduct {
  const { cardId, card, sealedProductId, sealedProduct, slab } = input;
  const given = PRODUCT_FIELDS.filter((field) => input[field] !== undefined);
  const isSealed = sealedProduct !== undefined || sealedProductId !== undefined;
  const hasSlab = slab !== undefined && slab !== null;
  const hasSerial = input.serial !== undefined && input.serial !== null;
  if (given.length > 1) problems.push({ path: `/${given[1]}`, issue: 'more_than_one_product' });
  else if (isSealed && hasSlab) problems.push({ path: '/slab', issue: 'only_for_cards' });
  else if (isSealed && hasSerial) problems.push({ path: '/serial', issue: 'only_for_cards' });
  // A scanned slab can wait for its card. Anything else needs to be something.
  else if (given.length === 0 && slab?.certNumber === undefined) {
    problems.push({ path: '/card', issue: 'required' });
  }

  const serial = hasSerial ? cleanSerial(input.serial ?? '') : null;
  if (serial === undefined) problems.push({ path: '/serial', issue: 'not_a_serial' });
  const certNumber =
    hasSlab && slab.certNumber !== undefined ? cleanCertNumber(slab.grader, slab.certNumber) : null;
  if (certNumber === undefined) problems.push({ path: '/slab/certNumber', issue: 'not_a_cert' });
  const grade = hasSlab && slab.grade !== undefined ? cleanGrade(slab.grader, slab.grade) : null;
  if (grade === undefined) problems.push({ path: '/slab/grade', issue: 'not_a_grade' });
  return {
    cardId,
    card: card === undefined ? undefined : cleanCard(card, '/card', problems),
    sealedProductId,
    sealedProduct:
      sealedProduct === undefined
        ? undefined
        : cleanSealedProduct(sealedProduct, '/sealedProduct', problems),
    copy: {
      serial: serial ?? null,
      grader: hasSlab ? slab.grader : null,
      certNumber: certNumber ?? null,
      grade: grade ?? null,
    },
  };
}

/** Finds the card or the box in the catalog, or adds it. */
async function resolveProduct(
  tx: Transaction,
  { cardId, card, sealedProductId, sealedProduct }: CleanProduct,
  userId: string,
): Promise<Pick<ItemRow, 'cardId' | 'sealedProductId'>> {
  const origin = fromSeller(userId);
  if (cardId !== undefined) {
    const [found] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.id, cardId));
    if (found === undefined) refuse([{ path: '/cardId', issue: 'not_found' }]);
  }
  if (sealedProductId !== undefined) {
    const [found] = await tx
      .select({ id: sealedProducts.id })
      .from(sealedProducts)
      .where(eq(sealedProducts.id, sealedProductId));
    if (found === undefined) refuse([{ path: '/sealedProductId', issue: 'not_found' }]);
  }
  if (card !== undefined) {
    const found = (await findOrCreateCards(tx, [card], origin)).get(card.identityKey);
    if (found === undefined) throw new Error('The card was not saved');
    refuse(playerProblems(card, found));
    return { cardId: found.id, sealedProductId: null };
  }
  if (sealedProduct !== undefined) {
    const [found] = await findOrCreateSealedProducts(tx, [sealedProduct], origin);
    if (found === undefined) throw new Error('The sealed product was not saved');
    refuse(boxProblems(found));
    return { cardId: null, sealedProductId: found.id };
  }
  return { cardId: cardId ?? null, sealedProductId: sealedProductId ?? null };
}

/** Another player or box under the same number is a question for the person, not a mistake in the request. */
const QUESTIONS = new Set(['other_player', 'other_product']);

function refuse(problems: Problem[]): void {
  if (problems.length === 0) return;
  if (problems.some((problem) => QUESTIONS.has(problem.issue))) {
    throw new HttpError(
      409,
      'catalog_conflict',
      'The catalog has something else under this number. Use the id in details, or add a variation',
      problems,
    );
  }
  throw new HttpError(400, 'invalid_request', 'The request body is not valid', problems);
}

/**
 * Adds one item, always private (LIST-2). The app may choose the id, so that a phone that was offline can
 * send the same item again: then nothing is added, and isNew is false.
 */
export async function addItem(
  tx: Transaction,
  { sellerId, userId }: Author,
  input: ProductInput & TermsInput & { id?: string | undefined },
): Promise<{ itemId: string; isNew: boolean }> {
  const problems: Problem[] = [];
  const product = cleanProduct(input, problems);
  refuse(problems);
  const [added] = await tx
    .insert(items)
    .values({
      ...(input.id === undefined ? {} : { id: input.id }),
      sellerId,
      ...product.copy,
      ...(await resolveProduct(tx, product, userId)),
      priceCents: input.priceCents ?? null,
      costCents: input.costCents ?? null,
      ships: input.ships ?? true,
    })
    .onConflictDoNothing({ target: items.id })
    .returning({ id: items.id });
  if (added !== undefined) return { itemId: added.id, isNew: true };
  const [existing] = await tx
    .select({ sellerId: items.sellerId })
    .from(items)
    .where(eq(items.id, input.id ?? ''));
  if (existing?.sellerId !== sellerId) throw new HttpError(409, 'id_taken', 'Choose another id');
  return { itemId: input.id ?? '', isNew: false };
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
        // The newest item comes first in a list, so each next row is a little older.
        createdAt: sql<Date>`now() - make_interval(secs => ${position++} * 0.000001)`,
      })),
    );
  }
}

interface Seller {
  id: string;
  plan: PlanId;
  ownerLevel: VerificationLevel;
}

/** Makes changes to what a seller publishes wait for each other, so that the plan limit holds. */
export async function lockSeller(tx: Transaction, sellerId: string): Promise<Seller> {
  const [seller] = await tx
    .select({ plan: sellerAccounts.plan, ownerUserId: sellerAccounts.ownerUserId })
    .from(sellerAccounts)
    .where(eq(sellerAccounts.id, sellerId))
    .for('no key update');
  if (seller === undefined) throw new Error('There is no such seller');
  const [owner] = await tx
    .select({ level: users.verificationLevel })
    .from(users)
    .where(eq(users.id, seller.ownerUserId));
  return { id: sellerId, plan: seller.plan, ownerLevel: owner?.level ?? 0 };
}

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
  (item.grader === null || (item.grade !== null && item.certNumber !== null));

const DENIALS: Record<ListingDenial | 'plan_limit', string> = {
  not_available: 'This item is reserved or sold',
  not_identified:
    'First say which card this is. A slab also needs its grade and certificate number',
  photo_required: 'An item that you ship needs a photo of the front',
  payouts_required: 'To sell online, first finish the ID and payout check',
  plan_limit: 'Your plan does not allow more published items',
};
const denied = (reason: keyof typeof DENIALS) => new HttpError(409, reason, DENIALS[reason]);

export interface BulkResult {
  done: string[];
  refused: { itemId: string; reason: ListingDenial | 'plan_limit' | 'not_found' }[];
}

/**
 * Publishes or takes down many items (LIST-3). Each item is decided on its own, in the order given, so
 * one without a photo does not stop the rest. When the plan is full, the remaining ones are refused.
 */
export async function setVisibility(
  tx: Transaction,
  { sellerId, userId }: Author,
  itemIds: readonly string[],
  visibility: Visibility,
): Promise<BulkResult> {
  const seller = await lockSeller(tx, sellerId);
  const rows = await tx
    .select()
    .from(items)
    .where(and(eq(items.sellerId, sellerId), inArray(items.id, [...itemIds])))
    .orderBy(asc(items.id)) // always the same order, so that two of these cannot block each other
    .for('update');
  const byId = new Map(rows.map((row) => [row.id, row]));
  let left = await countPublicationsLeft(tx, seller);
  const fronts = await itemsWithFront(tx, itemIds);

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
    const denial = visibilityDenial(factsOf(item, seller, fronts.has(itemId)), visibility);
    const isNewlyPublished = item.visibility === 'private';
    if (denial !== undefined) result.refused.push({ itemId, reason: denial });
    else if (isNewlyPublished && left < 1) result.refused.push({ itemId, reason: 'plan_limit' });
    else {
      if (isNewlyPublished) left -= 1;
      changed.push(item);
      result.done.push(itemId);
    }
  }
  if (changed.length === 0) return result;
  await tx
    .update(items)
    .set({ visibility, version: sql`${items.version} + 1` })
    .where(
      inArray(
        items.id,
        changed.map((item) => item.id),
      ),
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
  return result;
}

function factsOf(item: ItemRow, seller: Seller, hasFrontPhoto: boolean) {
  return {
    saleState: item.saleState,
    isIdentified: isIdentified(item),
    ships: item.ships,
    hasFrontPhoto,
    sellerLevel: seller.ownerLevel,
  };
}

export type ItemChange = ProductInput &
  TermsInput & { version: number; visibility?: Visibility | undefined };

/** Changes an item. The version says which state the person has seen. */
export async function changeItem(
  tx: Transaction,
  { sellerId, userId }: Author,
  itemId: string,
  { version, visibility, ...change }: ItemChange,
): Promise<void> {
  const seller = await lockSeller(tx, sellerId);
  const [item] = await tx.select().from(items).where(eq(items.id, itemId)).for('update');
  if (item === undefined) throw noSuchItem();
  if (item.version !== version) {
    throw new HttpError(
      409,
      'version_conflict',
      'Someone else has changed this item. Load it again',
    );
  }
  const { costCents, ...rest } = change;
  const isSold = item.saleState !== 'available';
  const changesMore =
    visibility !== undefined || Object.values(rest).some((value) => value !== undefined);
  if (isSold && changesMore) throw denied('not_available'); // what it cost can still be filled in

  const updated: ItemRow = {
    ...item,
    ...(await changedProduct(tx, item, change, userId)),
    ...(change.priceCents === undefined ? {} : { priceCents: change.priceCents }),
    ...(costCents === undefined ? {} : { costCents }),
    ...(change.ships === undefined ? {} : { ships: change.ships }),
    ...(visibility === undefined ? {} : { visibility }),
  };
  if (changesMore) {
    // Also when only the shipping changes: a listed item must keep what its visibility needs.
    const fronts = await itemsWithFront(tx, [itemId]);
    const facts = factsOf(updated, seller, fronts.has(itemId));
    const denial = listingDenial(facts, updated.visibility);
    if (denial !== undefined) throw denied(denial);
  }
  const isNewlyPublished = item.visibility === 'private' && updated.visibility !== 'private';
  if (isNewlyPublished && (await countPublicationsLeft(tx, seller)) < 1) throw denied('plan_limit');

  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...columns } = updated;
  await tx
    .update(items)
    .set({ ...columns, version: item.version + 1 })
    .where(eq(items.id, itemId));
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

/** The columns that say what the item is, or nothing when the change does not mention them. */
async function changedProduct(
  tx: Transaction,
  item: ItemRow,
  change: ProductInput,
  userId: string,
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
  return { ...product.copy, ...(await resolveProduct(tx, product, userId)) };
}

/** Deletes an item that is not reserved or sold. */
export async function deleteItem(
  tx: Transaction,
  jobs: JobSender,
  userId: string,
  itemId: string,
): Promise<void> {
  const [item] = await tx.select().from(items).where(eq(items.id, itemId)).for('update');
  if (item === undefined) throw noSuchItem();
  if (item.saleState !== 'available') throw denied('not_available');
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
  const membership = accountOf(req).memberships.find((one) => one.sellerId === item?.sellerId);
  if (membership === undefined) throw noSuchItem();
  return membership;
}

const otherItems = alias(items, 'other_items');

/** The same certificate on another item. Never tells about a private item of someone else. */
const hasDuplicateCert = sql<boolean>`exists (
  select 1 from ${items} other_items
  where ${otherItems.grader} = ${items.grader} and ${otherItems.certNumber} = ${items.certNumber}
    and ${otherItems.id} <> ${items.id}
    and ${otherItems.saleState} in ('available', 'reserved')
    and (${otherItems.sellerId} = ${items.sellerId} or ${otherItems.visibility} <> 'private')
)`;

export const ITEM_FLAGS = [
  'duplicate_cert',
  'cert_not_found',
  'cert_inactive',
  'grade_differs',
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
async function loadItems(db: Reader, where: SQL | undefined, showCost: boolean, limit: number) {
  const rows = await db
    .select({
      item: getTableColumns(items),
      card: cards,
      sealedProduct: sealedProducts,
      hasDuplicateCert,
      lookup: certLookups,
      microseconds: sql<string>`(extract(epoch from ${items.createdAt}) * 1000000)::bigint::text`,
    })
    .from(items)
    .leftJoin(cards, eq(cards.id, items.cardId))
    .leftJoin(sealedProducts, eq(sealedProducts.id, items.sealedProductId))
    .leftJoin(
      certLookups,
      and(eq(certLookups.grader, items.grader), eq(certLookups.certNumber, items.certNumber)),
    )
    .where(where)
    .orderBy(sql`${items.createdAt} desc`, sql`${items.id} desc`)
    .limit(limit);
  return rows.map(({ item: { costCents, ...item }, card, sealedProduct, ...row }) => ({
    ...item,
    ...(showCost ? { costCents } : {}),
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
    microseconds: row.microseconds,
  }));
}
export type ItemView = Awaited<ReturnType<typeof loadItems>>[number];

export async function loadItem(db: Reader, itemId: string, showCost: boolean): Promise<ItemView> {
  const [item] = await loadItems(db, eq(items.id, itemId), showCost, 1);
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
  const photos = await loadPhotos(db, storage, itemIds, onUnavailable);
  return views.map((view) => ({ ...view, photos: photos.get(view.id) ?? [] }));
}

export interface ItemFilter {
  sellerId: string;
  visibility?: Visibility | undefined;
  after?: string | undefined;
  limit: number;
}

/** A page of the inventory, newest first. */
export async function listItems(
  db: Reader,
  { sellerId, visibility, after, limit }: ItemFilter,
  showCost: boolean,
): Promise<{ items: ItemView[]; next: string | null }> {
  const place = after === undefined ? undefined : readCursor(after);
  const page = await loadItems(
    db,
    and(
      eq(items.sellerId, sellerId),
      visibility === undefined ? undefined : eq(items.visibility, visibility),
      place === undefined
        ? undefined
        : sql`(${items.createdAt}, ${items.id}) < (timestamptz 'epoch' + ${place.microseconds}::bigint * interval '1 microsecond', ${place.id}::uuid)`,
    ),
    showCost,
    limit + 1,
  );
  const last = page.length > limit ? page[limit - 1] : undefined;
  return { items: page.slice(0, limit), next: last === undefined ? null : writeCursor(last) };
}

/** Where a page ended. With microseconds, because a Date only has milliseconds. */
function writeCursor(item: ItemView): string {
  return Buffer.from(`${item.microseconds}|${item.id}`).toString('base64url');
}

const CURSOR = /^(\d{1,16})\|([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

function readCursor(cursor: string): { microseconds: string; id: string } {
  const [, microseconds, id] = CURSOR.exec(Buffer.from(cursor, 'base64url').toString()) ?? [];
  if (microseconds === undefined || id === undefined) {
    throw new HttpError(400, 'invalid_request', 'The request querystring is not valid', [
      { path: '/after', issue: 'not_a_cursor' },
    ]);
  }
  return { microseconds, id };
}
