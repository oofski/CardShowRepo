import { randomUUID } from 'node:crypto';

import {
  booths,
  type Database,
  items,
  publicBooths,
  sellerAccounts,
  shows,
  tell,
  type Transaction,
  users,
  writeAudit,
} from '@app/db';
import {
  boothAfter,
  type BoothEvent,
  type BoothState,
  cleanTableNumber,
  compareTables,
  COUNTED_SALE_STATES,
  tablesClash,
  tablesIn,
} from '@app/domain';
import { and, asc, eq, getTableColumns, gt, inArray, lte, ne, sql, type SQL } from 'drizzle-orm';

import type { LoadedAccount } from './accounts.ts';
import { badField, HttpError } from './errors.ts';
import { isAtBooth } from './listings.ts';
import {
  loadShow,
  lockManagedShow,
  lockShow,
  publicShow,
  refuseUnseenDays,
  withLocalDays,
} from './shows.ts';

type Reader = Pick<Database, 'select' | '$count'>;

const canBeSold = () => inArray(items.saleState, [...COUNTED_SALE_STATES]);

const sellerView = { handle: users.handle, displayName: users.displayName };

/** The public booths as everyone sees them, by table. */
async function loadPublicBooths(db: Reader, where: SQL) {
  const rows = await db
    .select({
      id: publicBooths.id,
      showId: publicBooths.showId,
      tableNumber: publicBooths.tableNumber,
      isConfirmed: publicBooths.isConfirmed,
      seller: sellerView,
      itemCount: sql<number>`(select count(*)::int from app.listings as listing where ${isAtBooth})`,
    })
    .from(publicBooths)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, publicBooths.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(where);
  return rows.sort(byTable);
}

function byTable(
  a: { tableNumber: string | null; seller: { handle: string } },
  b: typeof a,
): number {
  return (
    compareTables(a.tableNumber, b.tableNumber) || (a.seller.handle < b.seller.handle ? -1 : 1)
  );
}

/** None for a show that is over or cancelled. */
export async function listBooths(db: Reader, showId: string) {
  await loadShow(db, showId); // 404 for a show that does not exist
  return loadPublicBooths(db, eq(publicBooths.showId, showId));
}

/** The same answer for every booth that is not public, so that nobody learns of an invitation. */
export async function loadPublicBooth(db: Reader, boothId: string) {
  const [booth] = await loadPublicBooths(db, eq(publicBooths.id, boothId));
  // Through the view again: when the show moves between the two queries, the booth is not public any more.
  const [show] = await db
    .select(publicShow)
    .from(publicBooths)
    .innerJoin(shows, eq(shows.id, publicBooths.showId))
    .where(eq(publicBooths.id, boothId));
  if (booth === undefined || show === undefined) throw noSuchBooth();
  return { ...booth, show: withLocalDays(show) };
}

/** Booths as their seller sees them, the next show first. */
async function loadSellerBooths(db: Reader, where: SQL | undefined) {
  const rows = await db
    .select({
      id: booths.id,
      status: booths.status,
      tableNumber: booths.tableNumber,
      show: publicShow,
    })
    .from(booths)
    .innerJoin(shows, eq(shows.id, booths.showId))
    .where(where)
    .orderBy(asc(shows.startsAt), asc(shows.id));
  return rows.map(({ show, ...booth }) => ({ ...booth, show: withLocalDays(show) }));
}

/**
 * Where a seller is next, with invitations and refusals. isOver: where they have been, the last show first.
 * They need that to say where they sold something.
 */
export async function listSellerBooths(db: Reader, sellerId: string, isOver: boolean) {
  const ofSeller = eq(booths.sellerId, sellerId);
  const wasThere = inArray(booths.status, ['claimed', 'confirmed']);
  const found = await loadSellerBooths(
    db,
    isOver
      ? and(ofSeller, wasThere, lte(shows.endsAt, sql`now()`))
      : and(ofSeller, gt(shows.endsAt, sql`now()`)),
  );
  const isWaiting = and(
    eq(items.sellerId, sellerId),
    eq(items.visibility, 'next_show'),
    canBeSold(),
  );
  const hasShow = (await db.$count(publicBooths, eq(publicBooths.sellerId, sellerId))) > 0;
  return {
    booths: isOver ? found.toReversed() : found,
    itemsWithoutShow: hasShow ? 0 : await db.$count(items, isWaiting),
  };
}

export async function loadSellerBooth(db: Reader, boothId: string) {
  const [booth] = await loadSellerBooths(db, eq(booths.id, boothId));
  if (booth === undefined) throw noSuchBooth();
  return booth;
}

/** The booth of a seller at a show, or how it would begin. */
type Booth = Omit<typeof booths.$inferSelect, 'createdAt' | 'updatedAt' | 'status'> & {
  status: BoothState | 'none';
};

/** The caller has locked the show, so nothing changes between reading a booth and writing it. */
async function findPlace(tx: Transaction, showId: string, sellerId: string): Promise<Booth> {
  const [booth] = await tx
    .select()
    .from(booths)
    .where(and(eq(booths.showId, showId), eq(booths.sellerId, sellerId)));
  const none = { tableNumber: null, status: 'none', showAgrees: false } as const;
  return booth ?? { id: randomUUID(), showId, sellerId, ...none };
}

const DENIALS: Record<BoothState, [code: string, message: string]> = {
  invited: ['not_accepted', 'The seller has not accepted the invitation yet'],
  claimed: ['already_there', 'This seller is already at the show'],
  confirmed: ['already_there', 'This seller is already at the show'],
  refused: ['refused', 'The show has refused this booth'],
};

/** What an event says about the show. The others leave it as it was. */
const SHOW_AGREES: Partial<Record<BoothEvent, boolean>> = {
  claimed: false,
  table_claimed: false,
  invited: true,
  confirmed: true,
};

/** Every change of one booth goes through here. When a show moves, askSellersAgain changes all of them. */
async function save(
  tx: Transaction,
  actorId: string,
  booth: Booth,
  event: BoothEvent,
  tableNumber = booth.tableNumber,
): Promise<void> {
  const { id, showId, sellerId } = booth;
  const status = boothAfter(booth.status, event);
  if (status === undefined) {
    throw booth.status === 'none' ? noSuchBooth() : new HttpError(409, ...DENIALS[booth.status]);
  }
  // Whoever gives a table to a seller who has been asked again wants them there.
  const isAskedFor = event === 'table_assigned' && status === 'invited';
  const showAgrees = isAskedFor || (SHOW_AGREES[event] ?? booth.showAgrees);
  const next = { status, tableNumber, showAgrees };
  if (
    status === booth.status &&
    tableNumber === booth.tableNumber &&
    showAgrees === booth.showAgrees
  ) {
    return;
  }
  // Whenever only the seller says where they are.
  if (status === 'claimed' && event !== 'table_assigned') {
    await refuseTakenTable(tx, booth, tableNumber);
  }
  if (status === 'none') await tx.delete(booths).where(eq(booths.id, id));
  else if (booth.status === 'none') {
    await tx.insert(booths).values({ id, showId, sellerId, ...next, status });
  } else
    await tx
      .update(booths)
      .set({ ...next, status })
      .where(eq(booths.id, id));
  await writeAudit(tx, {
    actorId,
    action: `booth.${event}`,
    entity: 'booth',
    entityId: id,
    before: { showId, sellerId, status: booth.status, tableNumber: booth.tableNumber },
    after: { status, tableNumber },
  });
  // Of what the show has said. What the seller does themselves is no news for them.
  const about = { kind: 'booth_changed', groupId: id, refId: id, by: actorId } as const;
  await tell(tx, { ...about, to: 'seller', sellerId });
}

/** Two sellers can share a table, but only the show can say so. */
async function refuseTakenTable(tx: Transaction, booth: Booth, tableNumber: string | null) {
  const confirmed = await tx
    .select({ tableNumber: publicBooths.tableNumber })
    .from(publicBooths)
    .where(
      and(
        eq(publicBooths.showId, booth.showId),
        ne(publicBooths.sellerId, booth.sellerId),
        publicBooths.isConfirmed,
      ),
    );
  const wanted = tablesIn(tableNumber);
  if (confirmed.some((other) => tablesClash(tablesIn(other.tableNumber), wanted))) {
    throw new HttpError(409, 'table_taken', 'The show has given this table to another seller');
  }
}

/** Of a table number, as typed and as stored: whatever we answer can be sent back. */
export const TABLE_LENGTH = 80;

/** null = not known yet, and undefined = the request does not say. */
function readTable<T extends null | undefined>(typed: string | T): string | T {
  if (typeof typed !== 'string') return typed;
  const tableNumber = cleanTableNumber(typed);
  if (tableNumber === undefined) throw badField('/tableNumber', 'not_a_table');
  if (tableNumber.length > TABLE_LENGTH) throw badField('/tableNumber', 'too_big');
  return tableNumber;
}

export interface BoothClaim {
  showId: string;
  sellerId: string;
  /** The days of the show that the seller has seen. */
  dates: readonly string[];
  tableNumber?: TableInput;
}

/** The seller says that they are at a show. */
export async function claimBooth(
  tx: Transaction,
  actorId: string,
  { showId, sellerId, dates, tableNumber }: BoothClaim,
): Promise<string> {
  refuseUnseenDays(await lockShow(tx, showId), dates);
  const booth = await findPlace(tx, showId, sellerId);
  await save(tx, actorId, booth, 'claimed', readTable(tableNumber));
  return booth.id;
}
type TableInput = string | null | undefined;

export async function claimTable(
  tx: Transaction,
  account: LoadedAccount,
  boothId: string,
  typed: string | null,
): Promise<void> {
  const { booth } = await lockOwnBooth(tx, account, boothId);
  const tableNumber = readTable(typed);
  if (tableNumber === booth.tableNumber) return; // a confirmed table stays confirmed
  await save(tx, account.id, booth, 'table_claimed', tableNumber);
}

/** The seller accepts an invitation, or agrees to the new days of a show. */
export async function acceptInvitation(
  tx: Transaction,
  account: LoadedAccount,
  boothId: string,
  seenDates: readonly string[],
): Promise<void> {
  const { booth, show } = await lockOwnBooth(tx, account, boothId);
  refuseUnseenDays(show, seenDates);
  await save(tx, account.id, booth, booth.showAgrees ? 'accepted' : 'claim_renewed');
}

/** The seller leaves the show, or declines its invitation. */
export async function leaveShow(
  tx: Transaction,
  account: LoadedAccount,
  boothId: string,
): Promise<void> {
  const { booth } = await lockOwnBooth(tx, account, boothId);
  await save(tx, account.id, booth, 'left');
}

/** A booth of a seller that the caller works for. Someone else's looks like one that does not exist. */
async function lockOwnBooth(tx: Transaction, account: LoadedAccount, boothId: string) {
  const find = () => tx.select().from(booths).where(eq(booths.id, boothId));
  const [place] = await find();
  if (place === undefined) throw noSuchBooth();
  if (!account.memberships.some((one) => one.sellerId === place.sellerId)) throw noSuchBooth();
  const show = await lockShow(tx, place.showId);
  const [booth] = await find(); // again, because it can have changed while we waited
  if (booth === undefined) throw noSuchBooth();
  return { booth, show };
}

/** The show names a seller. Nobody sees it before the seller accepts. */
export async function inviteSeller(
  tx: Transaction,
  account: LoadedAccount,
  showId: string,
  { sellerHandle, tableNumber }: { sellerHandle: string; tableNumber?: TableInput },
): Promise<string> {
  await lockManagedShow(tx, account, showId);
  const [seller] = await tx
    .select({ id: sellerAccounts.id })
    .from(sellerAccounts)
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(
      and(
        eq(users.handle, sellerHandle),
        eq(users.status, 'active'),
        eq(sellerAccounts.isShop, true),
      ),
    );
  // One answer for an unknown handle, someone who does not sell and someone who is suspended.
  if (seller === undefined) throw new HttpError(404, 'not_found', 'There is no such seller');
  const booth = await findPlace(tx, showId, seller.id);
  // null, so that a refused table does not come back when the show names none.
  await save(tx, account.id, booth, 'invited', readTable(tableNumber ?? null));
  return booth.id;
}

export interface BoothDecision {
  decision?: 'confirm' | 'refuse' | undefined;
  tableNumber?: TableInput;
}

/** The show confirms or refuses a booth, or gives it a table. */
export async function decideBooth(
  tx: Transaction,
  account: LoadedAccount,
  { showId, boothId }: { showId: string; boothId: string },
  { decision, tableNumber }: BoothDecision,
): Promise<void> {
  await lockManagedShow(tx, account, showId);
  const [booth] = await tx
    .select(getTableColumns(booths))
    .from(booths)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, booths.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(and(eq(booths.id, boothId), onRoster(showId)));
  if (booth === undefined) throw noSuchBooth();
  const events = { confirm: 'confirmed', refuse: 'refused' } as const;
  const event = decision === undefined ? 'table_assigned' : events[decision];
  await save(tx, account.id, booth, event, readTable(tableNumber));
}

/** A suspended seller is gone here too, as if they had left. Nobody is told why. */
const onRoster = (showId: string) => and(eq(booths.showId, showId), eq(users.status, 'active'));

/** All booths for those who run the show, in every state. The caller has checked that they do. */
export async function loadRoster(db: Reader, showId: string) {
  const rows = await db
    .select({
      id: booths.id,
      status: booths.status,
      tableNumber: booths.tableNumber,
      seller: sellerView,
    })
    .from(booths)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, booths.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(onRoster(showId));
  const places = rows
    .filter((row) => row.status !== 'refused')
    .map((row) => ({ id: row.id, tables: tablesIn(row.tableNumber) }));
  const shared = new Set(
    places
      .filter((one) =>
        places.some((other) => other.id !== one.id && tablesClash(one.tables, other.tables)),
      )
      .map((one) => one.id),
  );
  return rows.sort(byTable).map((row) => ({ ...row, sharesTable: shared.has(row.id) }));
}

export async function loadRosterBooth(db: Reader, showId: string, boothId: string) {
  const booth = (await loadRoster(db, showId)).find((one) => one.id === boothId);
  if (booth === undefined) throw noSuchBooth();
  return booth;
}

function noSuchBooth(): HttpError {
  return new HttpError(404, 'not_found', 'There is no such booth');
}
