import { type Answer, ApiError, type Input } from '../api/call.ts';

/** What waits on this phone until it is sent. Nothing in here asks the browser or the API, so all of it can be tested. */
export type AddBody = Omit<Input<'POST /v1/items'>['body'], 'clientId' | 'sellerId'>;
type SaleBody = Omit<Input<'POST /v1/items/{itemId}/mark-sold'>['body'], 'clientId'>;
type PhotoBody = Input<'POST /v1/items/{itemId}/photos'>['body'];
export type Corners = NonNullable<
  Input<'POST /v1/items/{itemId}/photos/{photoId}/uploaded'>['body']['corners']
>;

/** The id of an item is not its clientId. Something new is known by the entry that adds it, until the API has answered. */
export type ItemRef = { itemId: string } | { addId: string };

export interface Problem {
  status: number;
  code: string;
  /** From the API, for a code that the app does not know. */
  message: string;
  requestId?: string;
  details?: NonNullable<ApiError['details']>;
}

/** A database on a phone can be older than the app. So no field is ever renamed, and new ones are optional. */
interface Common {
  /** Also the clientId, so sending it twice changes nothing. */
  id: string;
  userId: string;
  sellerId: string;
  madeAt: string;
  /** What the list shows. */
  title: string;
  /** draft: a box whose barcode nobody knows yet. stuck: the person has to say how it goes on. */
  state: 'waiting' | 'draft' | 'stuck' | 'done';
  /** A request went out and no clear answer came back. Nobody can change or delete it until there is one. */
  isUnclear: boolean;
  /** How often it has failed while the API was there. */
  tries: number;
  problem?: Problem;
  /** What the list says about it besides, by the codes of the API: it went out without the offer, for example. */
  notes?: readonly string[];
  doneAt?: string;
}

export type AddEntry = Common & {
  kind: 'add';
  body: AddBody;
  /** Of a draft: the digits of its barcode. */
  upc?: string;
  itemId?: string;
};
export type PhotoEntry = Common & {
  kind: 'photo';
  item: ItemRef;
  side: PhotoBody['kind'];
  contentType: PhotoBody['contentType'];
  bytes: number;
  /** Only when a person has seen them. */
  corners?: Corners;
  photoId?: string;
  url?: string;
  /** Milliseconds since 1970. */
  urlUntil?: number;
  isUploaded?: boolean;
};
export type SaleEntry = Common & {
  kind: 'sale';
  item: ItemRef;
  body: SaleBody;
  /** For the list. The body only has its id. */
  showName?: string;
  /** What adds the card once more, in case somebody has deleted it meanwhile. */
  again?: AddBody;
  /** Who had it on hold when it was sold to somebody else. It goes as soon as the person has seen it. */
  heldFor?: Answer<'POST /v1/items/{itemId}/mark-sold'>['heldFor'];
};
export type Entry = AddEntry | PhotoEntry | SaleEntry;

/** Only the person can say how it goes on, or has to know something. */
export const needsYou = (entry: Entry): boolean =>
  entry.state === 'stuck' ||
  entry.state === 'draft' ||
  (entry.kind === 'sale' && entry.heldFor !== undefined);

/** Two lanes, so that a sale never waits behind a photo. */
export type Lane = 'small' | 'photos';

/** Undefined until the API has given the item an id. Then the entry cannot go out yet. */
export function itemIdOf(entry: Entry, all: readonly Entry[]): string | undefined {
  if (entry.kind === 'add') return entry.itemId;
  if ('itemId' in entry.item) return entry.item.itemId;
  const { addId } = entry.item;
  const added = all.find((one) => one.id === addId);
  return added?.kind === 'add' ? added.itemId : undefined;
}

/** The same for an item that has got its id in the meantime and for one that is still new. */
const itemKey = (entry: Entry, all: readonly Entry[]): string | undefined => {
  if (entry.kind === 'add') return entry.id;
  if ('addId' in entry.item) return entry.item.addId;
  const { itemId } = entry.item;
  return all.find((one) => one.kind === 'add' && one.itemId === itemId)?.id ?? itemId;
};
export const isSameItem = (a: Entry, b: Entry, all: readonly Entry[]): boolean =>
  itemKey(a, all) === itemKey(b, all);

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
 * Of two fronts the API keeps the one that it hears of last, so a photo waits for the one that it replaces.
 * `sending`: the ids that are on their way already.
 */
export function nextEntry(
  all: readonly Entry[],
  { userId, lane, sending }: { userId: string; lane: Lane; sending: ReadonlySet<string> },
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
    if (entry.kind === 'photo') return entry.tries * 3 + SIDES.indexOf(entry.side);
    return entry.kind === 'sale' ? 0 : 1;
  };
  return canGo
    .toSorted((a, b) => rank(a) - rank(b) || (a.madeAt < b.madeAt ? -1 : 1))
    .find(
      (entry) =>
        entry.kind !== 'photo' ||
        !all.some((one) => one.state === 'waiting' && isBefore(one, entry, all)),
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
  if (status === 429) return { what: 'later', waitMs, isUnclear, tries: entry.tries };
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

/** What one step does to the entries on this phone. The file of a photo goes with its entry, and once it is done. */
export interface Change {
  put?: readonly Entry[];
  drop?: readonly string[];
}

/**
 * As it is kept. A second tap brings the same one, and by then it can be under way. Whoever took a photo of a new card
 * can still know that by its entry, while the API has given it an id already.
 */
export function kept(all: readonly Entry[], entry: Entry): Change | undefined {
  if (all.some(({ id }) => id === entry.id)) return undefined;
  const itemId = itemIdOf(entry, all);
  return {
    put: [entry.kind === 'add' || itemId === undefined ? entry : { ...entry, item: { itemId } }],
  };
}

/** The photos and the sale of a card that the API does not know yet. */
const partsOf = (all: readonly Entry[], addId: string) =>
  all.filter(
    (one): one is PhotoEntry | SaleEntry =>
      one.kind !== 'add' && 'addId' in one.item && one.item.addId === addId,
  );

/** It goes out again, as if it was new. */
export function again<E extends Entry>(entry: E): E {
  const next: E = { ...entry, state: 'waiting', tries: 0 };
  delete next.problem;
  return next;
}

/**
 * What a person does to an entry. Nothing while a request is under way or its answer is missing: the API may have saved
 * it as it was, and this phone would then show another price. A deleted card takes its photos and its sale along. An
 * entry with another id takes the place of this one.
 */
export function changed(
  all: readonly Entry[],
  id: string,
  how: ((entry: Entry) => Entry) | 'delete',
): Change | undefined {
  const entry = all.find((one) => one.id === id);
  if (entry === undefined) return undefined;
  // Something that broke three times would otherwise stay for ever.
  const mayGo = how === 'delete' && entry.state === 'stuck';
  if (entry.isUnclear && !mayGo) return undefined;
  const next = how === 'delete' ? undefined : how(entry);
  // The API has it. Whoever still had it open must not believe that it is gone or has another price.
  if (entry.state === 'done' && next?.state !== 'done') return undefined;
  if (next !== undefined) return { put: [next], drop: next.id === id ? [] : [id] };
  return { drop: [id, ...partsOf(all, id).map((one) => one.id)] };
}

/** Somebody has deleted the card that was sold. It is added once more, and the sale is about that one. */
export function addedAgain(
  all: readonly Entry[],
  saleId: string,
  addId: string,
): Change | undefined {
  const sale = all.find((one) => one.id === saleId);
  if (sale?.kind !== 'sale' || sale.again === undefined || sale.isUnclear) return undefined;
  const { userId, sellerId, madeAt, title, again: body } = sale;
  const base = {
    userId,
    sellerId,
    madeAt,
    title,
    state: 'waiting',
    isUnclear: false,
    tries: 0,
  } as const;
  return {
    put: [
      { ...base, id: addId, kind: 'add', body },
      { ...again(sale), item: { addId } },
    ],
  };
}

/** The API does not know this offer or this show any more. The sale counts without it, and the list says so. */
export function without(entry: Entry, field: 'offerId' | 'showId'): Entry {
  if (entry.kind !== 'sale') return entry;
  const { offerId: _offerId, ...rest } = entry.body;
  const isShow = field === 'showId';
  const body = isShow ? { ...entry.body, showId: null } : rest;
  const notes = [...(entry.notes ?? []), isShow ? 'no_such_show' : 'no_such_offer'];
  return { ...entry, body, notes, isUnclear: false };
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
