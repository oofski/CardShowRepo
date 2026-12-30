'use client';
import { type Query, useQueryClient } from '@tanstack/react-query';

import { ABOUT_SALES } from '../../api/about-items.ts';
import type { Answer, Input } from '../../api/call.ts';
import type { Offer, Waiting } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { dropItem } from '../../offline/copy.ts';
import { choose } from '../../parts/ask.tsx';
import { useMe } from '../../person.tsx';
import { go } from '../../router.tsx';
import { useOwnCard } from '../capture/own-list.ts';
import { collectionOf } from '../collection/words.ts';
import { withAnswer, withReplaced } from './turns.ts';

/** After these the page of the offer shows how it ended, and nothing has to be said on top of that. */
export const JUST_OVER = new Set(['offer_closed', 'not_your_turn', 'hold_over']);

/** Everything that is sent with one tap. */
export function useAnswers() {
  const refresh = ['GET /v1/offers/{offerId}', 'GET /v1/deals'] as const;
  // Somebody has the card on hold now, or not any more.
  const all = [...ABOUT_SALES, 'GET /v1/items'] as const;
  return {
    accept: useSend('POST /v1/offers/{offerId}/accept', { refresh: all }),
    decline: useSend('POST /v1/offers/{offerId}/decline', { refresh }),
    withdraw: useSend('POST /v1/offers/{offerId}/withdraw', { refresh }),
    letGo: useSend('POST /v1/reservations/{reservationId}/cancel', { refresh: all }),
    // The number of cards in the own collection too.
    done: useSend('POST /v1/reservations/{reservationId}/done', {
      refresh: [...all, 'GET /v1/me'],
    }),
  };
}

interface Pages {
  pages: Answer<'GET /v1/deals'>[];
}
/** Whether it is one of the lists of what is not over, of a shop or of all. The number in the menu is no list. */
const isPending = ({ queryKey: [, input], state: { data } }: Query): boolean =>
  (input as Partial<Input<'GET /v1/deals'>>).query?.tab === 'pending' &&
  (data as Partial<Pages> | undefined)?.pages !== undefined;

/** Puts what somebody has just answered into the lists of what waits, so that nothing in them can be answered twice. */
export function usePutAnswer(): (offerId: string, answer: Offer) => void {
  const queries = useQueryClient();
  return (offerId, answer) => {
    queries.setQueryData<Waiting>(
      ['GET /v1/me/waiting', {}],
      (known) => known && withAnswer(known, offerId, answer),
    );
    queries.setQueriesData<Pages>(
      { queryKey: ['GET /v1/deals'], predicate: isPending },
      (known) =>
        known && {
          ...known,
          pages: known.pages.map((page) => ({
            ...page,
            deals: [...withReplaced(page.deals, offerId, answer)],
          })),
        },
    );
  };
}

/** "It is done", for a card that was only shown. It asks first, because nobody can take it back. */
export function useHandOver(
  { you, other, hold, itemId }: Pick<Offer, 'you' | 'other' | 'hold' | 'itemId'>,
  done: Pick<ReturnType<typeof useAnswers>['done'], 'send'>,
): () => Promise<void> {
  const cardOf = useOwnCard();
  const shops = useMe()?.sellers ?? [];
  // Whoever works in a shop can have a collection of their own too, and only the card says where it is.
  const item = useAnswer(
    'GET /v1/items/{itemId}',
    you === 'buyer' || itemId === null ? 'skip' : { path: { itemId } },
  ).data;
  const shop = shops.find(({ sellerId }) => sellerId === item?.sellerId);
  const isInShop = shop !== undefined || (item === undefined && shops.length > 0);
  return async () => {
    if (hold === null) return;
    // Whose it is comes with the card, and somebody can be faster than that.
    const whose = item === undefined ? 'the collection' : collectionOf(shop?.role !== 'staff');
    const books =
      ' It does not count in the sales of your shop or under “Money”. If you want it there, tap “Sold” on the card instead.';
    const said = await choose<'done' | 'card' | 'no'>({
      title: `Does ${other.displayName} have the card?`,
      text: `It then leaves ${whose} for good. You cannot take this back.${isInShop ? books : ''}`,
      options: [
        { value: 'done', label: 'It is done' },
        ...(isInShop ? [{ value: 'card' as const, label: 'Open the card' }] : []),
        { value: 'no', label: 'Not yet' },
      ],
    });
    if (said === 'card' && itemId !== null) go(cardOf(itemId));
    if (said !== 'done') return;
    const { answer } = await done.send({ path: { reservationId: hold.id } });
    if (answer !== undefined && itemId !== null) await dropItem(itemId);
  };
}
