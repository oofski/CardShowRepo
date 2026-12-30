'use client';
import { useQueryClient } from '@tanstack/react-query';

import type { Listing } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { cardName, copyName, numberOf } from '../../text/card-name.ts';
import { money, priceText } from '../../text/money.ts';
import type { CardLook } from '../deals/CardLine.tsx';
import { aboutText } from '../home/moves.ts';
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

const LISTING = 'GET /v1/listings/{itemId}';
/** Of an offer for a card that nobody watches we have only one text, so the page asks for the card. */
const questionOf = ({ listing, offer }: OnList) =>
  listing === undefined && offer?.itemId ? { path: { itemId: offer.itemId } } : 'skip';

function lookOf({ kind, offer, online }: OnList, found: Listing | undefined): Look {
  const isAgreed = offer !== undefined && (kind === 'hold' || kind === 'counter');
  const price = isAgreed ? money(offer.amountCents) : found && priceText(found.price);
  const about = offer ?? online;
  const href = about ? `/deals/offers/${about.id}` : `/items/${found?.id}`;
  if (found === undefined) {
    const { title = '', photo = null, photoCut } = offer ?? {};
    const name = shortTitle(title);
    return {
      name,
      grade: gradeIn(title),
      number: numberIn(title),
      photo,
      cut: photoCut,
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
    cut: found.photo?.cut,
    large: found.photo?.large ?? null,
    price,
    href,
  };
}

/** What the list says about a card. */
export function useLook(card: OnList): Look {
  const asked = useAnswer(LISTING, questionOf(card), { goodFor: NAME_MS });
  return lookOf(card, card.listing ?? asked.data);
}

/** The same after a tap, of what is on the page already: a question names a card as the list does. */
export function useKnownLook(): (card: OnList) => Look {
  const queries = useQueryClient();
  return (card) =>
    lookOf(card, card.listing ?? queries.getQueryData<Listing>([LISTING, questionOf(card)]));
}
