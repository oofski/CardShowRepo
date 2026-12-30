'use client';
import type { Listing } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { cardName, copyName } from '../../text/card-name.ts';
import { money, priceText } from '../../text/money.ts';
import type { CardLook } from '../deals/YesSheet.tsx';
import { aboutText, numberOf } from '../home/moves.ts';
import { numberIn, shortTitle } from '../home/waits.ts';
import type { OnList } from './walk.ts';

/** The name of a card does not change, so one answer about it is good for a while. */
const NAME_MS = 5 * 60_000;

export interface Look extends CardLook {
  /** PSA 10. Empty while nobody knows it. */
  grade: string;
  /** What it costs this person: what the two have agreed on, or what the seller asks of them. */
  price: string | undefined;
  /** The large photo, where it stands alone. */
  large: string | null;
  href: string;
}

const gradeIn = (title: string) => /, ([A-Z]{3}(?: [\w.]+)?)$/.exec(title)?.[1] ?? '';

/** What the list says about a card. Of an offer for one that nobody watches we have only one text, so the page asks for it. */
export function useLook({ kind, listing, offer }: OnList): Look {
  const itemId = offer?.itemId;
  const mayAsk = listing === undefined && itemId ? { path: { itemId } } : 'skip';
  const asked = useAnswer('GET /v1/listings/{itemId}', mayAsk, { goodFor: NAME_MS });
  const found: Listing | undefined = listing ?? asked.data;
  const isAgreed = offer !== undefined && (kind === 'hold' || kind === 'counter');
  const price = isAgreed ? money(offer.amountCents) : found && priceText(found.price);
  const href = offer ? `/deals/offers/${offer.id}` : `/items/${found?.id}`;
  if (found === undefined) {
    const { title = '', photo = null } = offer ?? {};
    const name = shortTitle(title);
    return {
      name,
      grade: gradeIn(title),
      number: numberIn(title),
      photo,
      large: photo,
      price,
      href,
    };
  }
  return {
    name: cardName(found).line1,
    about: aboutText(found),
    grade: copyName(found),
    number: numberOf(found),
    photo: found.photo?.thumbnail ?? null,
    large: found.photo?.large ?? null,
    price,
    href,
  };
}
