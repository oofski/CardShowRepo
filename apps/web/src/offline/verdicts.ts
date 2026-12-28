import { type Answer, ApiError } from '../api/call.ts';
import {
  type Change,
  type Entry,
  isSameItem,
  itemIdOf,
  needsYou,
  partsOf,
  type PhotoEntry,
  type Problem,
} from './entries.ts';

// What the sender decides: what goes out next, and what an answer means. Only the sender loads it, because the first page
// has to be small. Nothing in here asks the browser or the API either.

/** Two lanes, so that a sale never waits behind a photo. */
export type Lane = 'small' | 'photos';

/** Whether `one` is a front that somebody has taken again with this photo. The same for a back. */
const isBefore = (one: Entry, photo: PhotoEntry, all: readonly Entry[]): boolean =>
  one.kind === 'photo' &&
  one.side === photo.side &&
  one.side !== 'other' &&
  one.userId === photo.userId &&
  one.madeAt < photo.madeAt &&
  isSameItem(one, photo, all);

/**
 * What goes out next in this lane. Sales first, because reception can be back for ten seconds only, then new items.
 * Of the photos first those that have failed least, then the fronts. Everything else in the order in which it was made.
 * Of two fronts the API keeps the one that it hears of last, so a photo waits for the one that it replaces, unless that
 * one has broken off: it can be too large for this connection, and goes when the new one has arrived, see finished().
 * `sending`: the ids that are on their way already. `cutOffs`: how often a photo broke off on its way.
 */
export function nextEntry(
  all: readonly Entry[],
  {
    userId,
    lane,
    sending,
    cutOffs,
  }: {
    userId: string;
    lane: Lane;
    sending: ReadonlySet<string>;
    cutOffs?: ReadonlyMap<string, number>;
  },
): Entry | undefined {
  const sales = all.filter((entry) => entry.kind === 'sale' && entry.state !== 'done');
  const canGo = all.filter(
    (entry) =>
      entry.userId === userId &&
      entry.state === 'waiting' &&
      !sending.has(entry.id) &&
      (entry.kind === 'photo') === (lane === 'photos') &&
      (entry.kind === 'add' || itemIdOf(entry, all) !== undefined) &&
      // Nobody needs the photos of a card that is sold.
      (entry.kind !== 'photo' || !sales.some((sale) => isSameItem(sale, entry, all))),
  );
  const rank = (entry: Entry) => {
    if (entry.kind === 'photo') {
      const failed = entry.tries + (cutOffs?.get(entry.id) ?? 0);
      return failed * SIDES.length + SIDES.indexOf(entry.side);
    }
    return entry.kind === 'sale' ? 0 : 1;
  };
  return canGo
    .toSorted((a, b) => rank(a) - rank(b) || (a.madeAt < b.madeAt ? -1 : 1))
    .find(
      (entry) =>
        entry.kind !== 'photo' ||
        !all.some(
          (one) => one.state === 'waiting' && !cutOffs?.has(one.id) && isBefore(one, entry, all),
        ),
    );
}
const SIDES: PhotoEntry['side'][] = ['front', 'back', 'other'];

export type Verdict =
  | { what: 'done' }
  /** Again after this time. When it is long, the list says until when. */
  | { what: 'later'; waitMs: number; isUnclear: boolean; tries: number }
  /** Again at once, without this field, and the list says so. */
  | { what: 'without'; field: 'offerId' | 'showId' }
  /** The card is sold, so its photo goes. */
  | { what: 'drop' }
  | { what: 'stuck'; problem: Problem }
  /** Nothing of this person goes out before they have done something about it. */
  | { what: 'stop'; problem: Problem }
  | { what: 'sign_in' };

const AGAIN_MS = 5_000;
/** A mistake of ours that comes back must not hold up everything behind it. */
const TIMES_BROKEN = 3;

/** Without the class, which a database does not keep. */
export const problemOf = ({ status, code, message, requestId, details }: ApiError): Problem => ({
  status,
  code,
  message,
  ...(requestId !== undefined && { requestId }),
  ...(details !== undefined && { details }),
});

/**
 * What an answer means for the entry that it is about. `result` is what call() gave or threw, and `entry` is as it was
 * before: when an earlier answer got lost, a "not now" does not make it clear what has become of that one.
 */
export function verdictOf(entry: Entry, result: unknown): Verdict {
  if (!(result instanceof ApiError)) {
    // Something between us and the API can say yes to everything. Only the API knows the id.
    const { id } = (result ?? {}) as { id?: unknown };
    if (typeof id === 'string') return { what: 'done' };
    return { what: 'later', waitMs: AGAIN_MS, isUnclear: true, tries: entry.tries };
  }
  const { status, code, waitMs = AGAIN_MS } = result;
  const problem = problemOf(result);
  const { isUnclear } = entry;
  if (status === 429 || result.isUndone)
    return { what: 'later', waitMs, isUnclear, tries: entry.tries };
  if (code === 'offline' || code === 'unavailable') {
    return { what: 'later', waitMs, isUnclear: true, tries: entry.tries };
  }
  if (status >= 500) {
    const tries = entry.tries + 1;
    if (tries >= TIMES_BROKEN) return { what: 'stuck', problem };
    return { what: 'later', waitMs, isUnclear: true, tries };
  }
  if (status === 401) return { what: 'sign_in' };
  if (STOPS.has(code)) return { what: 'stop', problem };
  if (entry.kind === 'sale' && code === 'no_such_offer')
    return { what: 'without', field: 'offerId' };
  if (entry.kind === 'sale' && code === 'no_such_show') return { what: 'without', field: 'showId' };
  if (entry.kind === 'photo' && code === 'not_available') return { what: 'drop' };
  if (code === 'too_many_uploads') {
    return { what: 'later', waitMs: 60_000, isUnclear, tries: entry.tries };
  }
  return { what: 'stuck', problem };
}
const STOPS = new Set([
  'account_suspended',
  'account_required',
  'verification_required',
  'update_required', // the version of the app, and not what waits
]);

/** The API does not know this offer or this show any more. The sale counts without it, and the list says so. */
export function without(entry: Entry, field: 'offerId' | 'showId'): Entry {
  if (entry.kind !== 'sale') return entry;
  const { offerId: _offerId, ...rest } = entry.body;
  const isShow = field === 'showId';
  const body = isShow ? { ...entry.body, showId: null } : rest;
  const notes = [...(entry.notes ?? []), isShow ? 'no_such_show' : 'no_such_offer'];
  return { ...entry, body, notes, isUnclear: false };
}

/** A sale that was made without a connection, by a clock that is wrong. `ahead`: by how much, as the API has said now. */
export function withRightTime(entry: Entry, ahead: number): Entry {
  if (entry.kind !== 'sale' || entry.ahead === undefined || !entry.body.soldAt) return entry;
  const { ahead: before, ...rest } = entry;
  const soldAt = new Date(Date.parse(entry.body.soldAt) + before - ahead).toISOString();
  return { ...rest, body: { ...entry.body, soldAt } };
}

/** The API has said yes to it. */
export function finished(
  all: readonly Entry[],
  entry: Entry,
  answer: unknown,
  doneAt: string,
): Change {
  const base = { ...entry, state: 'done' as const, isUnclear: false, doneAt };
  delete base.problem;
  if (base.kind === 'add') {
    const { id: itemId } = answer as Answer<'POST /v1/items'>;
    // Its photos and its sale can wait for longer than this entry is there, for example through a sign-out.
    const parts = partsOf(all, base.id).map((one) => ({ ...one, item: { itemId } }));
    return { put: [{ ...base, itemId }, ...parts] };
  }
  if (base.kind === 'photo') {
    delete base.url; // whoever has it can upload something
    // Those that were stuck must not come after it, or they would take its place.
    const before = all.filter((one) => one.state !== 'done' && isBefore(one, base, all));
    return { put: [base], drop: before.map(({ id }) => id) };
  }
  const { priceCents, heldFor } = answer as Answer<'POST /v1/items/{itemId}/mark-sold'>;
  const photos = all.filter(
    (one) => one.kind === 'photo' && one.state !== 'done' && isSameItem(one, base, all),
  );
  return {
    // What the API has saved counts, and not what this phone remembers.
    put: [{ ...base, body: { ...base.body, priceCents }, ...(heldFor && { heldFor }) }],
    drop: photos.map(({ id }) => id),
  };
}

const DAY_MS = 86_400_000;

/** What was sent more than a day ago. */
export function outdated(all: readonly Entry[], now: number): Change | undefined {
  const drop = all
    .filter((entry) => entry.state === 'done' && !needsYou(entry))
    .filter(({ doneAt, madeAt }) => now - Date.parse(doneAt ?? madeAt) > DAY_MS)
    .map(({ id }) => id);
  return drop.length === 0 ? undefined : { drop };
}
