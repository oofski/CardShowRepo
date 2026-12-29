'use client';
import { ABOUT_SALES } from '../../api/about-items.ts';
import type { Offer } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { dropItem } from '../../offline/copy.ts';
import { ask, choose } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { useMe, usePayments } from '../../person.tsx';
import { go } from '../../router.tsx';
import { money } from '../../text/money.ts';
import { totalOf } from '../../text/states.ts';
import { useOwnCard } from '../capture/own-list.ts';
import { collectionHref, collectionOf } from '../collection/words.ts';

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

export type OfferSheetName = 'counter' | 'buy' | 'sold';

/** After these the page shows how the offer ended, and nothing has to be said on top of that. */
const JUST_OVER = new Set(['offer_closed', 'not_your_turn', 'hold_over']);

interface OfferBarProps {
  offer: Offer;
  by: ReturnType<typeof useAnswers>;
  onOpen: (sheet: OfferSheetName) => void;
}

/** Its owner has said that the buyer has the card, which was only shown. */
export const isHandedOver = ({ inCollection, hold }: Offer): boolean =>
  inCollection && hold?.endedBecause === 'sold';

/** Whether there is anything to do. Only a seller has nothing left once an offer came to nothing. */
export const hasAnswers = (offer: Offer): boolean => {
  const { status, hold, sale, you, itemId, inCollection, canBeDone } = offer;
  const isRunning = status === 'open' || hold?.isActive === true || canBeDone;
  const hasCard = itemId !== null || (inCollection && !isHandedOver(offer));
  return isRunning || sale !== null || (you === 'buyer' && hasCard);
};

/** What somebody can do with an offer now, and why it did not work. The API says whose turn it is. */
export function OfferBar({
  offer,
  by,
  priceCents,
  onOpen,
}: OfferBarProps & {
  /** What the card costs, when that is known. */
  priceCents: number | null;
}) {
  const { status, isYourTurn, hold, sale, you, other, itemId, channel, inCollection } = offer;
  const isBuyer = you === 'buyer';
  let content;
  if (status === 'open') {
    content = isYourTurn ? (
      <Answers offer={offer} by={by} onOpen={onOpen} />
    ) : (
      <TakeBack offer={offer} by={by} />
    );
  } else if (inCollection && (hold?.isActive || offer.canBeDone)) {
    content = <HeldCard offer={offer} by={by} />;
  } else if (hold?.isActive && channel === 'booth') {
    content = <Held offer={offer} by={by} onOpen={onOpen} />;
  } else if (sale !== null) {
    content = (
      <Button kind="main" href={`/deals/sales/${sale.id}`}>
        {isBuyer ? 'See the purchase' : 'See the sale'}
      </Button>
    );
  } else {
    // One that is only shown has no page of its own that a buyer could open from here.
    content = (
      <Button kind="main" href={inCollection ? collectionHref(other.handle) : `/items/${itemId}`}>
        {inCollection ? 'See the collection' : 'Look at the card'}
      </Button>
    );
  }
  return (
    <div className="answers">
      {Object.values(by).map(
        (one) =>
          !JUST_OVER.has(one.error?.code ?? '') && (
            <Refused
              key={one.route}
              by={one}
              values={{ price: priceCents === null ? undefined : money(priceCents) }}
            />
          ),
      )}
      {content}
    </div>
  );
}

function Answers({ offer, by: { accept, decline }, onOpen }: OfferBarProps) {
  const { id, you, channel, amountCents } = offer;
  const path = { offerId: id };
  const payments = usePayments();
  /** Saying yes charges the card of this person, so a sheet says that first. */
  const isPurchase = you === 'buyer' && channel === 'online';
  const isSending = accept.isSending || decline.isSending;
  return (
    <>
      {(channel === 'booth' || payments) && (
        <>
          <Button
            kind="main"
            isBusy={accept.isSending}
            isDisabled={decline.isSending}
            onTap={() => (isPurchase ? onOpen('buy') : accept.send({ path }))}
            needsConnection
          >
            {isPurchase ? `Buy it for ${money(totalOf(offer))}` : `Accept ${money(amountCents)}`}
          </Button>
          <Button kind="second" isDisabled={isSending} onTap={() => onOpen('counter')}>
            Other price
          </Button>
        </>
      )}
      <Button
        kind="second"
        isBusy={decline.isSending}
        isDisabled={accept.isSending}
        onTap={() => decline.send({ path })}
        needsConnection
      >
        No thanks
      </Button>
    </>
  );
}

function TakeBack({ offer: { id }, by: { withdraw } }: Pick<OfferBarProps, 'offer' | 'by'>) {
  return (
    <Button
      kind="second"
      isBusy={withdraw.isSending}
      onTap={() => withdraw.send({ path: { offerId: id } })}
      needsConnection
    >
      Take it back
    </Button>
  );
}

function Held({ offer: { you, hold, amountCents }, by: { letGo }, onOpen }: OfferBarProps) {
  const isBuyer = you === 'buyer';
  async function end() {
    if (hold === null) return;
    const isSure = await ask({
      title: isBuyer ? 'Let it go?' : 'End the hold?',
      text: `The card is free for everybody at once.${isBuyer ? '' : ' Other offers do not come back.'}`,
      yes: isBuyer ? 'Let it go' : 'End the hold',
      no: 'Keep it',
      careful: true,
    });
    if (isSure) await letGo.send({ path: { reservationId: hold.id } });
  }
  return (
    <>
      {!isBuyer && (
        <Button kind="main" onTap={() => onOpen('sold')}>
          Sold for {money(amountCents)}
        </Button>
      )}
      <Button kind="second" isBusy={letGo.isSending} onTap={end} needsConnection>
        {isBuyer ? 'Let it go' : 'End the hold'}
      </Button>
    </>
  );
}

/**
 * A card that was only shown. The two write to each other how they pay, and its owner says when the buyer has it. That can
 * be after it was held.
 */
function HeldCard({
  offer: { you, other, hold, itemId, threadId, canWrite },
  by: { letGo, done },
}: Pick<OfferBarProps, 'offer' | 'by'>) {
  const isBuyer = you === 'buyer';
  const cardOf = useOwnCard();
  const shops = useMe()?.sellers ?? [];
  // Whoever works in a shop can have a collection of their own too, and only the card says where it is.
  const item = useAnswer(
    'GET /v1/items/{itemId}',
    isBuyer || itemId === null ? 'skip' : { path: { itemId } },
  ).data;
  const shop = shops.find(({ sellerId }) => sellerId === item?.sellerId);
  const isInShop = shop !== undefined || (item === undefined && shops.length > 0);
  async function end() {
    if (hold === null) return;
    const isSure = await ask({
      title: isBuyer ? 'Let it go?' : 'End the hold?',
      text: 'The card is not held any more then. An offer that is over does not come back.',
      yes: isBuyer ? 'Let it go' : 'End the hold',
      no: 'Keep it',
      careful: true,
    });
    if (isSure) await letGo.send({ path: { reservationId: hold.id } });
  }
  async function finish() {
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
  }
  return (
    <>
      {threadId !== null && canWrite && (
        <Button kind="main" href={`/deals/messages/${threadId}`}>
          Write to {other.displayName}
        </Button>
      )}
      {!isBuyer && (
        <Button
          kind="second"
          isBusy={done.isSending}
          isDisabled={letGo.isSending}
          onTap={finish}
          needsConnection
        >
          It is done
        </Button>
      )}
      {hold?.isActive && (
        <Button
          kind="second"
          isBusy={letGo.isSending}
          isDisabled={done.isSending}
          onTap={end}
          needsConnection
        >
          {isBuyer ? 'Let it go' : 'End the hold'}
        </Button>
      )}
    </>
  );
}
