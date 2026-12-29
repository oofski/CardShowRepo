'use client';
import { ABOUT_SALES } from '../../api/about-items.ts';
import type { Offer } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { dropItem } from '../../offline/copy.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { usePayments } from '../../person.tsx';
import { money } from '../../text/money.ts';
import { totalOf } from '../../text/states.ts';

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

/** Whether there is anything to do. Only a seller has nothing left once an offer came to nothing. */
export const hasAnswers = ({ status, hold, sale, you, itemId }: Offer): boolean =>
  status === 'open' ||
  hold?.isActive === true ||
  sale !== null ||
  (you === 'buyer' && itemId !== null);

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
  const { status, isYourTurn, hold, sale, you, itemId, channel, inCollection } = offer;
  const isBuyer = you === 'buyer';
  let content;
  if (status === 'open') {
    content = isYourTurn ? (
      <Answers offer={offer} by={by} onOpen={onOpen} />
    ) : (
      <TakeBack offer={offer} by={by} />
    );
  } else if (hold?.isActive && inCollection) {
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
    content = (
      <Button kind="main" href={`/items/${itemId}`}>
        Look at the card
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

/** A card that was only shown. The two write to each other how they pay, and its owner says when the buyer has it. */
function HeldCard({
  offer: { you, other, hold, itemId, threadId },
  by: { letGo, done },
}: Pick<OfferBarProps, 'offer' | 'by'>) {
  const isBuyer = you === 'buyer';
  async function end() {
    if (hold === null) return;
    const isSure = await ask({
      title: isBuyer ? 'Let it go?' : 'End the hold?',
      text: 'The card stays in the collection, and others can make an offer for it again.',
      yes: isBuyer ? 'Let it go' : 'End the hold',
      no: 'Keep it',
      careful: true,
    });
    if (isSure) await letGo.send({ path: { reservationId: hold.id } });
  }
  async function finish() {
    if (hold === null) return;
    const isSure = await ask({
      title: `Does ${other.displayName} have the card?`,
      text: 'It then leaves your collection for good. You cannot take this back.',
      yes: 'It is done',
      no: 'Not yet',
    });
    if (!isSure) return;
    const { answer } = await done.send({ path: { reservationId: hold.id } });
    if (answer !== undefined && itemId !== null) await dropItem(itemId);
  }
  return (
    <>
      {threadId !== null && (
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
      <Button
        kind="second"
        isBusy={letGo.isSending}
        isDisabled={done.isSending}
        onTap={end}
        needsConnection
      >
        {isBuyer ? 'Let it go' : 'End the hold'}
      </Button>
    </>
  );
}
