import { isDeepStrictEqual } from 'node:util';

import {
  booths,
  type Database,
  follows,
  publicBooths,
  shows,
  tell,
  type Transaction,
  users,
  writeAudit,
} from '@app/db';
import { boothAfter, cleanTimeZone, localDay, readShowDays, type ShowDay } from '@app/domain';
import { and, asc, eq, getTableColumns, gt, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';

import { type LoadedAccount, findByHandle } from './accounts.ts';
import { badField, HttpError } from './errors.ts';
import { refuse } from './products.ts';

type Reader = Pick<Database, 'select'>;
type ShowRow = typeof shows.$inferSelect;

const isOver = sql<boolean>`${shows.endsAt} <= now()`;

/** What everyone may know about a show. Never add the organizer or the version here. */
export const publicShow = {
  id: shows.id,
  name: shows.name,
  venue: shows.venue,
  city: shows.city,
  region: shows.region,
  timeZone: shows.timeZone,
  website: shows.website,
  startsAt: shows.startsAt,
  endsAt: shows.endsAt,
  hours: shows.days,
  isOn: sql<boolean>`${shows.cancelledAt} is null and ${shows.startsAt} <= now() and ${shows.endsAt} > now()`,
  isOver,
  isCancelled: sql<boolean>`${shows.cancelledAt} is not null`,
  // With eq(), because drizzle leaves the table out of a column that stands in the text itself.
  boothCount: sql<number>`(select count(*)::int from ${publicBooths} where ${eq(publicBooths.showId, shows.id)})`,
};

/** Adds the days on the clock of the show, so that no phone converts them to its own. */
export function withLocalDays<S extends Pick<ShowRow, 'timeZone'> & { hours: ShowRow['days'] }>({
  hours,
  ...show
}: S) {
  const days = hours.map((day) => ({
    ...localDay(day, show.timeZone),
    opensAt: new Date(day.opensAt),
    closesAt: new Date(day.closesAt),
  }));
  return { ...show, days };
}

/** A page of the shows that are not over, the next one first. */
export async function listShows(
  db: Reader,
  { after, limit }: { after?: string | undefined; limit: number },
) {
  const place = after === undefined ? undefined : readCursor(after);
  const page = await db
    .select(publicShow)
    .from(shows)
    .where(
      and(
        gt(shows.endsAt, sql`now()`),
        place === undefined
          ? undefined
          : sql`(${shows.startsAt}, ${shows.id}) > (${place.startsAt}::timestamptz, ${place.id}::uuid)`,
      ),
    )
    .orderBy(asc(shows.startsAt), asc(shows.id))
    .limit(limit + 1);
  const last = page.length > limit ? page[limit - 1] : undefined;
  return {
    shows: page.slice(0, limit).map(withLocalDays),
    next: last === undefined ? null : writeCursor(last),
  };
}

/** Where a page ended. Anyone can read it, so it only has what the page shows too. */
function writeCursor({ startsAt, id }: Pick<ShowRow, 'startsAt' | 'id'>): string {
  return Buffer.from(`${startsAt.getTime()}|${id}`).toString('base64url');
}

const CURSOR = /^(\d{1,13})\|([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

function readCursor(cursor: string): { startsAt: string; id: string } {
  const [, milliseconds, id] = CURSOR.exec(Buffer.from(cursor, 'base64url').toString()) ?? [];
  if (milliseconds === undefined || id === undefined) {
    throw new HttpError(400, 'invalid_request', 'The request querystring is not valid', [
      { path: '/after', issue: 'not_a_cursor' },
    ]);
  }
  return { startsAt: new Date(Number(milliseconds)).toISOString(), id };
}

/** The one that is on, or the next one. */
export async function loadNextShow(db: Reader) {
  const [show] = await db
    .select(publicShow)
    .from(shows)
    .where(and(gt(shows.endsAt, sql`now()`), isNull(shows.cancelledAt)))
    .orderBy(asc(shows.startsAt), asc(shows.id))
    .limit(1);
  return show === undefined ? null : withLocalDays(show);
}

/** All that are on at this moment, or else only the next one. */
export async function loadShowsNow(db: Reader) {
  const isAhead = and(gt(shows.endsAt, sql`now()`), isNull(shows.cancelledAt));
  const next = db
    .select({ id: shows.id })
    .from(shows)
    .where(isAhead)
    .orderBy(asc(shows.startsAt), asc(shows.id))
    .limit(1);
  const found = await db
    .select(publicShow)
    .from(shows)
    .where(and(isAhead, or(lte(shows.startsAt, sql`now()`), eq(shows.id, next))))
    .orderBy(asc(shows.startsAt), asc(shows.id));
  return found.map(withLocalDays);
}

/** Also a show that is over or cancelled, so that an old link explains itself. */
export async function loadShow(db: Reader, showId: string) {
  const [show] = await db.select(publicShow).from(shows).where(eq(shows.id, showId));
  if (show === undefined) throw noSuchShow();
  return withLocalDays(show);
}

/** A show as those who run it see it. */
export async function loadManagedShow(db: Reader, account: LoadedAccount, showId: string) {
  const [show] = await db
    .select({
      ...publicShow,
      version: shows.version,
      organizerUserId: shows.organizerUserId,
      organizer: { handle: users.handle, displayName: users.displayName },
    })
    .from(shows)
    .leftJoin(users, eq(users.id, shows.organizerUserId))
    .where(eq(shows.id, showId));
  if (show === undefined || !runsShow(account, show)) throw noSuchShow();
  const { organizerUserId: _organizerUserId, ...managed } = show;
  return withLocalDays(managed);
}

function runsShow(account: LoadedAccount, show: Pick<ShowRow, 'organizerUserId'>): boolean {
  return account.isAdmin || show.organizerUserId === account.id;
}

/**
 * Makes changes to a show and to its booths wait for each other. Each of them starts here. Nothing changes
 * any more once a show is over or cancelled.
 */
export async function lockShow(tx: Transaction, showId: string): Promise<ShowRow> {
  return lock(tx, showId, () => true);
}

/** The same for those who run the show. For anyone else there is no such show. */
export async function lockManagedShow(
  tx: Transaction,
  account: LoadedAccount,
  showId: string,
): Promise<ShowRow> {
  return lock(tx, showId, (show) => runsShow(account, show));
}

async function lock(
  tx: Transaction,
  showId: string,
  mayChange: (show: ShowRow) => boolean,
): Promise<ShowRow> {
  const [found] = await tx
    .select({ show: getTableColumns(shows), isOver })
    .from(shows)
    .where(eq(shows.id, showId))
    .for('no key update');
  if (found === undefined || !mayChange(found.show)) throw noSuchShow();
  if (found.show.cancelledAt !== null) {
    throw new HttpError(409, 'show_cancelled', 'This show is cancelled');
  }
  if (found.isOver) throw new HttpError(409, 'show_over', 'This show is over');
  return found.show;
}

export interface ShowInput {
  name: string;
  venue: string;
  city: string;
  region: string;
  timeZone: string;
  website?: string | null | undefined;
  days: ShowDay[];
  /** null = only admins run it. */
  organizerHandle?: string | null | undefined;
}

export async function addShow(
  tx: Transaction,
  actorId: string,
  { timeZone, days, website = null, organizerHandle = null, ...texts }: ShowInput,
): Promise<string> {
  const values = {
    ...texts,
    website,
    ...readTimes(days, timeZone),
    organizerUserId: await findOrganizer(tx, organizerHandle),
  };
  const [show] = await tx.insert(shows).values(values).returning({ id: shows.id });
  if (show === undefined) throw new Error('The show was not saved');
  await writeAudit(tx, {
    actorId,
    action: 'show.created',
    entity: 'show',
    entityId: show.id,
    after: values,
  });
  return show.id;
}

const findOrganizer = async (tx: Transaction, handle: string | null) =>
  handle === null ? null : (await findByHandle(tx, handle)).id;

/** What we store about the time of a show, or an error that names each wrong day. */
function readTimes(days: readonly ShowDay[], typedZone: string) {
  const timeZone = cleanTimeZone(typedZone);
  if (timeZone === undefined) throw badField('/timeZone', 'not_a_time_zone');
  const { hours, problems } = readShowDays(days, timeZone);
  refuse(problems.map(({ index, field, issue }) => ({ path: `/days/${index}/${field}`, issue })));
  const [first, last] = [hours[0], hours.at(-1)];
  if (first === undefined || last === undefined) throw new Error('A show has at least one day');
  const [startsAt, endsAt] = [new Date(first.opensAt), new Date(last.closesAt)];
  if (endsAt.getTime() <= Date.now()) throw badField('/days', 'in_the_past');
  return { timeZone, days: hours, startsAt, endsAt };
}

export type ShowChange = { [K in keyof ShowInput]?: ShowInput[K] | undefined } & {
  version: number;
  isCancelled?: true | undefined;
};

/** startsAt and endsAt follow from the days. */
const CHANGEABLE = [
  'name',
  'venue',
  'city',
  'region',
  'timeZone',
  'website',
  'days',
  'organizerUserId',
  'cancelledAt',
] as const;

/** Changes or cancels a show. The version says which state the person has seen. */
export async function changeShow(
  tx: Transaction,
  account: LoadedAccount,
  showId: string,
  { version, isCancelled, timeZone, days, website, organizerHandle, ...texts }: ShowChange,
): Promise<void> {
  const show = await lockManagedShow(tx, account, showId);
  if (organizerHandle !== undefined && !account.isAdmin) {
    throw new HttpError(403, 'admin_only', 'Only an admin can say who runs a show');
  }
  if (show.version !== version) {
    throw new HttpError(
      409,
      'version_conflict',
      'Someone else has changed this show. Load it again',
    );
  }
  const oldDays = show.days.map((day) => localDay(day, show.timeZone));
  const changesTime = timeZone !== undefined || days !== undefined;
  const updated: ShowRow = {
    ...show,
    name: texts.name ?? show.name,
    venue: texts.venue ?? show.venue,
    city: texts.city ?? show.city,
    region: texts.region ?? show.region,
    ...(website === undefined ? {} : { website }),
    // With another time zone alone, the clock at the show still says the same.
    ...(changesTime ? readTimes(days ?? oldDays, timeZone ?? show.timeZone) : {}),
    ...(organizerHandle === undefined
      ? {}
      : { organizerUserId: await findOrganizer(tx, organizerHandle) }),
    ...(isCancelled ? { cancelledAt: new Date() } : {}),
  };
  const changed = CHANGEABLE.filter((field) => !isDeepStrictEqual(updated[field], show[field]));
  if (changed.length === 0) return;
  const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...columns } = updated;
  await tx
    .update(shows)
    .set({ ...columns, version: version + 1 })
    .where(eq(shows.id, showId));
  await writeAudit(tx, {
    actorId: account.id,
    action: isCancelled ? 'show.cancelled' : 'show.changed',
    entity: 'show',
    entityId: showId,
    before: Object.fromEntries(changed.map((field) => [field, show[field]])),
    after: Object.fromEntries(changed.map((field) => [field, updated[field]])),
  });
  const oldDates = new Set(oldDays.map((day) => day.date));
  const newDays = updated.days.map((day) => localDay(day, updated.timeZone));
  const isMoved = newDays.some((day) => !oldDates.has(day.date));
  if (isMoved) await askSellersAgain(tx, account.id, showId);
  if (isMoved || isCancelled) await tellOfShow(tx, account.id, showId);
}

/** Everyone who has a table there or is invited, and everyone who follows the show. */
async function tellOfShow(tx: Transaction, by: string, showId: string): Promise<void> {
  const tables = await tx
    .select({ id: booths.id, sellerId: booths.sellerId })
    .from(booths)
    .where(and(eq(booths.showId, showId), ne(booths.status, 'refused')));
  const followers = await tx
    .select({ userId: follows.userId })
    .from(follows)
    .where(eq(follows.showId, showId));
  const booth = { kind: 'booth_changed', by, to: 'seller' } as const;
  const show = { kind: 'show_changed', groupId: showId, refId: showId, by, to: 'person' } as const;
  await tell(tx, [
    ...tables.map(({ id, sellerId }) => ({ ...booth, groupId: id, refId: id, sellerId })),
    ...followers.map(({ userId }) => ({ ...show, userId })),
  ]);
}

/** The sellers agreed to the old days. Nobody may be shown on a day that they did not agree to. */
async function askSellersAgain(tx: Transaction, actorId: string, showId: string): Promise<void> {
  const rows = await tx
    .select({ id: booths.id, status: booths.status })
    .from(booths)
    .where(eq(booths.showId, showId));
  const asked = rows.filter((row) => boothAfter(row.status, 'show_moved') !== row.status);
  if (asked.length === 0) return;
  const ids = asked.map((booth) => booth.id);
  await tx.update(booths).set({ status: 'invited' }).where(inArray(booths.id, ids));
  await writeAudit(
    tx,
    asked.map(({ id, status }) => ({
      actorId,
      action: 'booth.show_moved',
      entity: 'booth' as const,
      entityId: id,
      before: { status },
      after: { status: 'invited' },
    })),
  );
}

/** The seller agrees to the days on their page. The show can have moved since they opened it. */
export function refuseUnseenDays(show: ShowRow, seenDates: readonly string[]): void {
  if (show.days.some((day) => !seenDates.includes(localDay(day, show.timeZone).date))) {
    throw new HttpError(409, 'show_moved', 'The show has other days by now. Load it again');
  }
}

function noSuchShow(): HttpError {
  return new HttpError(404, 'not_found', 'There is no such show');
}
