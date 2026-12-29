import type { Answer, ApiError, Input } from '../api/call.ts';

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
  /**
   * For the own collection, without a price. Then sellerId is empty while the collection has not begun: the API makes it
   * with the first card, and knows whose it is.
   */
  isForCollection?: true;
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
  /**
   * Only when it was made before the API had said its time: by how much the phone took its clock for wrong. By the time
   * that it goes out the phone knows better, see withRightTime().
   */
  ahead?: number;
  /** Who had it on hold when it was sold to somebody else. It goes as soon as the person has seen it. */
  heldFor?: Answer<'POST /v1/items/{itemId}/mark-sold'>['heldFor'];
};
export type Entry = AddEntry | PhotoEntry | SaleEntry;

/** Only the person can say how it goes on, or has to know something. */
export const needsYou = (entry: Entry): boolean =>
  entry.state === 'stuck' ||
  entry.state === 'draft' ||
  (entry.kind === 'sale' && entry.heldFor !== undefined);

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
export const partsOf = (all: readonly Entry[], addId: string) =>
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
