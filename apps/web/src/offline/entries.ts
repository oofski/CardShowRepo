import { type Answer, ApiError, type Input } from '../api/call.ts';

/** What waits on this phone until it is sent. Nothing in here asks the browser or the API, so all of it can be tested. */
type AddBody = Omit<Input<'POST /v1/items'>['body'], 'clientId' | 'sellerId'>;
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
  requestId?: string | undefined;
  details?: ApiError['details'];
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
  doneAt?: string;
}

export type AddEntry = Common & { kind: 'add'; body: AddBody; itemId?: string };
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
  /** Who had it on hold when it was sold to somebody else. */
  heldFor?: Answer<'POST /v1/items/{itemId}/mark-sold'>['heldFor'];
};
export type Entry = AddEntry | PhotoEntry | SaleEntry;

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

/**
 * What goes out next in this lane. Sales first, because reception can be back for ten seconds only, then new items.
 * Of the photos first those that have failed least, then the fronts. Everything else in the order in which it was made.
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
  return canGo.toSorted((a, b) => rank(a) - rank(b) || (a.madeAt < b.madeAt ? -1 : 1))[0];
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

/** What an answer means for the entry that it is about. `result` is what call() gave or threw. */
export function verdictOf(entry: Entry, result: unknown): Verdict {
  if (!(result instanceof ApiError)) {
    // Something between us and the API can say yes to everything. Only the API knows the id.
    const { id } = (result ?? {}) as { id?: unknown };
    if (typeof id === 'string') return { what: 'done' };
    return { what: 'later', waitMs: AGAIN_MS, isUnclear: true, tries: entry.tries };
  }
  const { status, code, message, requestId, details, waitMs = AGAIN_MS } = result;
  const problem: Problem = {
    status,
    code,
    message,
    ...(requestId !== undefined && { requestId }),
    ...(details !== undefined && { details }),
  };
  if (status === 429) return { what: 'later', waitMs, isUnclear: false, tries: entry.tries };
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
    return { what: 'later', waitMs: 60_000, isUnclear: false, tries: entry.tries };
  }
  return { what: 'stuck', problem };
}
const STOPS = new Set(['account_suspended', 'account_required', 'verification_required']);
