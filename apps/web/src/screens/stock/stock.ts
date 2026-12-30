import type { Copy, Hold, Item, Table } from '../../offline/copy.ts';
import type { AddBody, AddEntry, Entry, ItemRef, SaleEntry } from '../../offline/entries.ts';
import type { Cut } from '../../api/schema.ts';
import type { Badged } from '../../parts/Badge.tsx';
import { cardName } from '../../text/card-name.ts';

// What the inventory shows: the copy of the own cards, with what waits on this phone laid over it.

/** One card, also one that this phone has not sent yet. */
export interface Line {
  /** The id of the item, or of the entry that adds it. */
  id: string;
  ref: ItemRef;
  sellerId: string;
  /** As the API knows it. */
  item?: Item;
  name: Badged | string;
  photo: string | null;
  cut?: Cut | undefined;
  priceCents: number | null;
  /** Nobody has said which card it is. */
  isUnnamed: boolean;
  /** Somebody has it on hold. */
  isHeld: boolean;
  /** It is sold on this phone, and the API does not know that yet. */
  sale?: SaleEntry;
}

/** A card that only this phone knows, as the parts show it. Undefined when it has only an id: then its title counts. */
export function nameOf({ card, sealedProduct, slab, serial }: AddBody): Badged | undefined {
  if (!card && !sealedProduct && !slab) return undefined;
  return {
    card: card
      ? {
          player: card.player,
          year: card.year,
          brand: card.brand,
          setName: card.setName,
          insertName: card.insertName ?? '',
          cardNumber: card.cardNumber ?? '',
          variation: card.variation ?? '',
          parallel: card.parallel ?? '',
          isAutograph: card.isAutograph ?? null,
          isRookie: card.isRookie ?? null,
        }
      : null,
    sealedProduct: sealedProduct ?? null,
    slab: slab
      ? { grader: slab.grader, grade: slab.grade ?? null, certNumber: slab.certNumber ?? null }
      : null,
    serial: serial ?? null,
  };
}

/** The small one of the front, for a list. */
export function photoOf(item: Pick<Item, 'photos'> | undefined): Pick<Line, 'photo' | 'cut'> {
  const front = item?.photos.find(({ thumbnail }) => thumbnail !== null);
  return { photo: front?.thumbnail ?? null, cut: front?.cut };
}

const slabText = (slab: Item['slab'] | AddBody['slab']): string | undefined =>
  slab?.certNumber ? `${slab.grader} ${slab.certNumber}` : undefined;

/** Whether an offer still holds its card. Without a connection nobody tells us that the time is over. */
export const isHolding = ({ hold }: Hold, now: number): boolean =>
  hold !== null && (hold.expiresAt === null || Date.parse(hold.expiresAt) > now);

/** The newest first. What this phone has sold and sent is gone, also while the copy is older than that. */
export function linesOf(
  { items, holds }: Pick<Copy, 'items' | 'holds'>,
  waiting: readonly Entry[],
  sellerId: string,
  now: number,
): Line[] {
  const sales = new Map<string, SaleEntry>();
  const added: AddEntry[] = [];
  for (const entry of waiting) {
    if (entry.kind === 'sale') {
      sales.set('itemId' in entry.item ? entry.item.itemId : entry.item.addId, entry);
    } else if (entry.kind === 'add' && entry.sellerId === sellerId) added.push(entry);
  }
  const isOver = new Set(holds.filter((one) => !isHolding(one, now)).map(({ itemId }) => itemId));
  /** The sale of a card that was new can know it by either of its ids. */
  const saleOf = (...ids: (string | undefined)[]) =>
    ids.map((id) => (id === undefined ? undefined : sales.get(id))).find((sale) => sale);
  // While its answer is missing, the copy can have a card already. Then it is the one with the same slab.
  const slabs = new Map(items.map(({ id, slab }) => [slabText(slab), id]));
  const idOf = ({ itemId, isUnclear, body }: AddEntry) =>
    itemId ?? (isUnclear ? slabs.get(slabText(body.slab) ?? '') : undefined);
  const addIds = new Map(added.map((entry) => [idOf(entry), entry.id]));

  // What is sent stands in the copy. When it does not any more, somebody has sold or deleted it.
  const fresh = added
    .filter((entry) => idOf(entry) === undefined)
    .map(({ id, title, body }): Line => {
      const sale = saleOf(id);
      return {
        id,
        ref: { addId: id },
        sellerId,
        name: (body.cardId === undefined ? nameOf(body) : undefined) ?? title,
        photo: null,
        priceCents: body.priceCents ?? null,
        isUnnamed: [body.card, body.cardId, body.sealedProduct, body.sealedProductId].every(
          (one) => one === undefined,
        ),
        isHeld: false,
        ...(sale && { sale }),
      };
    });
  const old = items.map((item): Line => {
    const sale = saleOf(item.id, addIds.get(item.id));
    return {
      id: item.id,
      ref: { itemId: item.id },
      sellerId,
      item,
      name: item,
      ...photoOf(item),
      priceCents: item.priceCents,
      isUnnamed: item.card === null && item.sealedProduct === null,
      isHeld: item.saleState === 'reserved' && !isOver.has(item.id),
      ...(sale && { sale }),
    };
  });
  return [...fresh.toReversed(), ...old].filter(({ sale }) => sale?.state !== 'done');
}

/** In the order of the chips. */
export const FILTERS = [
  { name: 'all', label: 'All' },
  { name: 'unnamed', label: 'Without a name' },
  { name: 'look', label: 'Look at these' },
  { name: 'live', label: 'For sale' },
  { name: 'hold', label: 'On hold' },
  { name: 'next_show', label: 'Next show' },
  { name: 'teaser', label: 'Coming soon' },
  { name: 'private', label: 'Only my shop' },
  { name: 'collection', label: 'Shown in the collection' },
] as const;
export type Filter = (typeof FILTERS)[number]['name'];
export const readFilter = (text: string | null): Filter =>
  FILTERS.find(({ name }) => name === text)?.name ?? 'all';

/** Everybody sees it in the collection of the owner, also when nobody can buy it. A copy of an older app does not say it. */
export const isSeenThere = ({ isShownInCollection }: Item): boolean => Boolean(isShownInCollection);

/** Something about it is wrong, or we have asked something. */
const needsLook = ({ flags, removal, photos }: Item) =>
  flags.length > 0 ||
  removal !== null ||
  photos.some(({ status, certCheck }) => status === 'rejected' || certCheck === 'unreadable');

export function fits({ item, sale, isUnnamed, isHeld }: Line, filter: Filter): boolean {
  if (filter === 'all') return true;
  if (sale !== undefined) return false; // nobody has to do anything about it any more
  if (filter === 'unnamed') return isUnnamed;
  if (item === undefined) return filter === 'private'; // new, so nobody else sees it
  if (filter === 'look') return needsLook(item);
  if (filter === 'hold') return isHeld;
  if (filter === 'collection') return isSeenThere(item);
  if (filter === 'private' && isSeenThere(item)) return false;
  return item.visibility === filter;
}

/** Who sees cards that somebody takes down. `stay`: so many of them are shown in a collection, for example in yours. */
export function takenDownText(count: number, stay: number, collection: string): string {
  if (stay === 0) return 'Only your shop sees them then.';
  if (stay === count)
    return `Nobody can buy them then, but everyone still sees them in ${collection}.`;
  return `Only your shop sees them then, but everyone still sees ${stay} of them in ${collection}.`;
}

/** Without accents, so that Doncic finds Dončić. */
const plain = (text: string) => text.normalize('NFD').replaceAll(/\p{M}/gu, '').toLowerCase();

/** All that somebody can look for: name, set, grade, the number of the slab and the serial number. */
const texts = new WeakMap<object, string>();
function textOf({ name }: Line): string {
  if (typeof name === 'string') return plain(name);
  const found = texts.get(name) ?? plain(`${cardName(name).spoken} ${name.slab?.certNumber ?? ''}`);
  texts.set(name, found);
  return found;
}

/** Those that have all the words, in any order. */
export function search(lines: readonly Line[], words: string): readonly Line[] {
  const all = plain(words).split(/\s+/).filter(Boolean);
  if (all.length === 0) return lines;
  return lines.filter((line) => {
    const text = textOf(line);
    return all.every((word) => text.includes(word));
  });
}

/** For somebody who has deleted a card that was sold: what adds it again. Never what it cost. */
export function againOf({ card, sealedProduct, slab, serial, priceCents }: Item): AddBody {
  return {
    ...(card && { cardId: card.id }),
    ...(sealedProduct && { sealedProductId: sealedProduct.id }),
    ...(slab && {
      slab: {
        grader: slab.grader,
        ...(slab.certNumber !== null && { certNumber: slab.certNumber }),
        ...(slab.grade !== null && { grade: slab.grade }),
      },
    }),
    ...(serial !== null && { serial }),
    priceCents,
    ships: false,
  };
}

const DAY_MS = 86_400_000;

/**
 * Where somebody can have sold a card that they enter now: at the shows that are on, and at those of the last days, which
 * the copy has too. Sellers also trade on the evening before.
 */
export function placesOf(tables: readonly Table[], now: number) {
  const near = tables.filter(
    ({ status, show }) =>
      status !== 'refused' && !show.isCancelled && Date.parse(show.startsAt) - now < DAY_MS,
  );
  const isOn = ({ show }: Table) =>
    Date.parse(show.startsAt) <= now && now <= Date.parse(show.endsAt);
  return {
    shows: near.map(({ show }) => show),
    present: near.find(isOn)?.show,
    isOneOver: near.some(({ show }) => Date.parse(show.endsAt) < now),
  };
}
