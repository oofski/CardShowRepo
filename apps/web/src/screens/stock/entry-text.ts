import { ApiError } from '../../api/call.ts';
import { type Refusal, refusalText } from '../../api/refusals.ts';
import type { AddEntry, Entry, Problem, SaleEntry } from '../../offline/entries.ts';
import { cardName } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { dayText, timeText } from '../../text/times.ts';
import { nameOf } from './stock.ts';

const join = (parts: (string | undefined)[], between: string) =>
  parts.filter((part) => part !== undefined && part !== '').join(between);
const asked = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? 'Ask me' : money(cents);

/** Sold for $420 · 2:02 PM · Dallas Card Show */
export const saleText = ({ body, showName }: SaleEntry): string =>
  join([`Sold for ${money(body.priceCents)}`, timeText(body.soldAt ?? ''), showName], ' · ');

const SIDES = { front: 'Photo of the front', back: 'Photo of the back', other: 'Photo' };

/** What the list says below the title. Never what a card cost. */
export function entryText(entry: Entry): string {
  if (entry.kind === 'sale') return saleText(entry);
  if (entry.kind === 'photo') return SIDES[entry.side];
  if (entry.isForCollection) return 'New card for your collection';
  const { sealedProduct, sealedProductId, priceCents } = entry.body;
  const isBox = [entry.upc, sealedProduct, sealedProductId].some((one) => one !== undefined);
  return `${isBox ? 'New box' : 'New card'} · ${asked(priceCents)}`;
}

/** A sale is final. Everything else can still be changed where it has arrived. */
const LATE: Record<Entry['kind'] | 'collected', { sent: string; underWay: string }> = {
  sale: {
    sent: 'It cannot be changed any more.',
    underWay: 'It cannot be changed any more. We know in a moment whether it has arrived.',
  },
  add: {
    sent: 'You can change or delete it on its page in your inventory.',
    underWay: 'You can change or delete it in your inventory as soon as it has arrived.',
  },
  collected: {
    sent: 'You can change or delete it on its page in your collection.',
    underWay: 'You can change or delete it in your collection as soon as it has arrived.',
  },
  photo: {
    sent: 'You can delete it on the page of its card.',
    underWay: 'You can delete it on the page of its card as soon as it has arrived.',
  },
};

/** For somebody who wanted to change or delete it, and was too late. */
export function lateText(entry: Entry | undefined): { title: string; text: string } {
  if (entry === undefined) {
    return {
      title: 'It is not here any more',
      text: 'It was changed or deleted in another window of the app.',
    };
  }
  const isCollected = entry.kind === 'add' && entry.isForCollection;
  const { sent, underWay } = LATE[isCollected ? 'collected' : entry.kind];
  if (entry.state === 'done') {
    return { title: 'It is sent already', text: `${sent} ${entryText(entry)}` };
  }
  if (entry.isUnclear) return { title: 'It is on its way already', text: underWay };
  return {
    title: 'Look at it again',
    text: 'Something has happened to it in another window of the app.',
  };
}

/** What a refusal of the API means, in the words that the whole app has for it. */
export function problemText(entry: Entry, problem: Problem): Refusal {
  const error = errorOf(entry, problem);
  return refusalText(error.route, error);
}

/** For the parts that show a refusal. */
export const errorOf = (entry: Entry, { status, ...body }: Problem): ApiError =>
  new ApiError(
    entry.kind === 'add' && entry.isForCollection ? ROUTES.collected : ROUTES[entry.kind],
    status,
    body,
  );
const ROUTES = {
  collected: 'POST /v1/me/collection',
  add: 'POST /v1/items',
  photo: 'POST /v1/items/{itemId}/photos',
  sale: 'POST /v1/items/{itemId}/mark-sold',
} as const;

/** What happened to an entry on its way, by the code of the API. */
export function noteText(entry: Entry, code: string): string {
  if (entry.kind === 'photo') return 'The card is sold, so its photo is not needed.';
  return problemText(entry, { status: 409, code, message: '' }).text;
}

function moreAbout({ body, upc }: AddEntry): (string | undefined)[] {
  const name = nameOf(body);
  const { slab } = body;
  return [
    name && cardName(name).spoken,
    slab ? join([slab.grader, slab.certNumber], ' ') : undefined,
    upc && `Barcode ${upc}`,
  ];
}

/** The last way out: everything that somebody needs to type it in again somewhere else, or to tell the owner. */
export function asText(entry: Entry): string {
  const isSale = entry.kind === 'sale';
  const at = (isSale ? entry.body.soldAt : undefined) ?? entry.madeAt;
  return join(
    [
      entry.title,
      ...(entry.kind === 'add' ? moreAbout(entry) : []),
      isSale ? `Sold for ${money(entry.body.priceCents)}` : entryText(entry),
      `${dayText(at)}, ${timeText(at, Date.parse(at))}`,
      isSale ? (entry.showName ?? 'Not at a show') : undefined,
    ],
    '\n',
  );
}
