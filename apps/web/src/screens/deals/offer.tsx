'use client';
import './deals.css';

import { useState } from 'react';

import { now } from '../../api/clock.ts';
import type { ListingPage, Offer } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Button, IconButton } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { PersonLine } from '../../parts/PersonLine.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Steps } from '../../parts/Steps.tsx';
import { useMe, usePayments, useShop } from '../../person.tsx';
import { money } from '../../text/money.ts';
import { tableText } from '../../text/place.ts';
import { amountText, offerState, totalOf } from '../../text/states.ts';
import { timeText } from '../../text/times.ts';
import { SoldSheet } from '../stock/SoldSheet.tsx';
import { AcceptSheet } from './AcceptSheet.tsx';
import { CounterSheet } from './CounterSheet.tsx';
import { Said } from './Said.tsx';
import { endOf } from './turns.ts';
import { useSeen, useWatched, WATCH_MS } from './watched.ts';

const ROUTE = 'GET /v1/offers/{offerId}';

/** An answer to an offer is a new one. The address can be that of an older turn, for example out of the news. */
const lastTurn = (offer: Offer & { turns: Offer[] }): Offer => offer.turns.at(-1) ?? offer;
/** Something can still happen without this person. */
const isAlive = ({ status, hold, sale }: Offer): boolean =>
  status === 'open' || hold?.isActive === true || sale?.state === 'reserved';

export default function OfferPage({ id }: { id: string }) {
  const asked = useWatched(ROUTE, { path: { offerId: id } }, (known) =>
    isAlive(lastTurn(known)) ? WATCH_MS : undefined,
  );
  const offer = asked.data && lastTurn(asked.data);
  useSeen(offer?.id);
  if (offer === undefined) {
    return (
      <Frame title="Offer" back="/deals">
        <Loaded by={asked} shapes="page">
          {() => null}
        </Loaded>
      </Frame>
    );
  }
  return <Negotiation offer={offer} asked={asked} turns={asked.data?.turns ?? []} />;
}

interface NegotiationProps {
  offer: Offer;
  asked: ReturnType<typeof useWatched<typeof ROUTE>>;
  turns: readonly Offer[];
}

/** After these the page shows how the offer ended, and nothing has to be said on top of that. */
const JUST_OVER = new Set(['offer_closed', 'not_your_turn', 'hold_over']);

function Negotiation({ offer, asked, turns }: NegotiationProps) {
  const { id, you, other, itemId, status, channel, amountCents, hold, sale, isYourTurn } = offer;
  const isBuyer = you === 'buyer';
  const isOnline = channel === 'online';
  const payments = usePayments();
  const me = useMe();
  const [sheet, setSheet] = useState<'counter' | 'buy' | 'sold'>();
  const refresh = [ROUTE, 'GET /v1/deals'] as const;
  const accept = useSend('POST /v1/offers/{offerId}/accept', { refresh });
  const decline = useSend('POST /v1/offers/{offerId}/decline', { refresh });
  const withdraw = useSend('POST /v1/offers/{offerId}/withdraw', { refresh });
  const letGo = useSend('POST /v1/reservations/{reservationId}/cancel', { refresh });
  const sends = [accept, decline, withdraw, letGo];
  const isSending = sends.some((one) => one.isSending);

  // The offer itself does not say where the seller stands, and what the card costs only to the seller.
  const listing = useAnswer(
    'GET /v1/listings/{itemId}',
    isBuyer && itemId !== null ? { path: { itemId } } : 'skip',
  ).data;
  // And at the table people can agree on something else than the offer.
  const bought = useAnswer(
    'GET /v1/sales/{saleId}',
    sale !== null && !isOnline ? { path: { saleId: sale.id } } : 'skip',
  ).data;
  const priceCents = isBuyer ? (listing?.price.cents ?? null) : offer.askingPriceCents;

  const path = { offerId: id };
  async function endHold() {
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

  const isOpen = status === 'open';
  const isHeld = hold?.isActive === true && !isOnline;
  /** What began before payments were switched off can only end. */
  const isStuck = isOpen && isOnline && !payments;
  let bar;
  if (isOpen && isYourTurn) {
    bar = (
      <div className="answers">
        {!isStuck && (
          <>
            <Button
              kind="main"
              isBusy={accept.isSending}
              isDisabled={isSending && !accept.isSending}
              onTap={() => (isBuyer && isOnline ? setSheet('buy') : accept.send({ path }))}
              needsConnection
            >
              {isBuyer && isOnline
                ? `Buy it for ${money(totalOf(offer))}`
                : `Accept ${money(amountCents)}`}
            </Button>
            <Button kind="second" isDisabled={isSending} onTap={() => setSheet('counter')}>
              Other price
            </Button>
          </>
        )}
        <Button
          kind="second"
          isBusy={decline.isSending}
          isDisabled={isSending && !decline.isSending}
          onTap={() => decline.send({ path })}
        >
          No thanks
        </Button>
      </div>
    );
  } else if (isOpen) {
    bar = (
      <div className="answers">
        <Button
          kind="second"
          isBusy={withdraw.isSending}
          onTap={() => withdraw.send({ path })}
          needsConnection
        >
          Take it back
        </Button>
      </div>
    );
  } else if (isHeld) {
    bar = (
      <div className="answers">
        {!isBuyer && (
          <Button kind="main" onTap={() => setSheet('sold')}>
            Sold for {money(amountCents)}
          </Button>
        )}
        <Button kind="second" isBusy={letGo.isSending} onTap={endHold} needsConnection>
          {isBuyer ? 'Let it go' : 'End the hold'}
        </Button>
      </div>
    );
  } else if (sale !== null) {
    bar = (
      <div className="answers">
        <Button kind="main" href={`/deals/sales/${sale.id}`}>
          {isBuyer ? 'See the purchase' : 'See the sale'}
        </Button>
      </div>
    );
  } else if (isBuyer && itemId !== null) {
    bar = (
      <div className="answers">
        <Button kind="main" href={`/items/${itemId}`}>
          Look at the card
        </Button>
      </div>
    );
  }

  const state = offerState(offer, now(), {
    table: tableOf(listing),
    paidCents: bought?.priceCents,
  });
  const steps = isOnline
    ? ['Sent', 'Accepted', 'Paid', 'Shipped', 'Complete']
    : ['Sent', 'Accepted', 'Sold at the table'];
  const { handledBy } = offer;
  return (
    <Frame
      title="Offer"
      back="/deals"
      bar={bar}
      icons={
        offer.threadId !== null && (
          <IconButton
            icon="message"
            label={`Write to ${other.displayName}`}
            href={`/deals/messages/${offer.threadId}`}
          />
        )
      }
    >
      <Loaded by={asked}>
        {() => (
          <div className="stack narrow">
            <Steps steps={steps} done={Math.min(doneOf(offer), steps.length)} />
            <Said
              state={state}
              until={isAlive(offer) ? endOf({ offer }) : null}
              onEnd={asked.reload}
            />
            {isStuck && (
              <Note
                kind="info"
                text="Nobody can pay online at the moment, so this offer can only end."
              />
            )}
            {sends.map(
              (one) =>
                !JUST_OVER.has(one.error?.code ?? '') && (
                  <Refused
                    key={one.route}
                    by={one}
                    values={{ price: priceCents === null ? undefined : money(priceCents) }}
                  />
                ),
            )}
            {isOnline && !isBuyer && isOpen && !isStuck && (
              <p className="muted">
                When you agree, the buyer pays at once, and you send the card.
                {offer.youGetCents !== null && ` You get ${money(offer.youGetCents)} after fees.`}
              </p>
            )}
            <ul className="rows">
              <CardRow
                item={offer.title}
                photo={offer.photo}
                {...(itemId !== null && {
                  href: isBuyer ? `/items/${itemId}` : `/inventory/${itemId}`,
                })}
              />
            </ul>
            <section className="panel">
              <PersonLine person={other} {...(isBuyer && { href: `/sellers/${other.handle}` })} />
            </section>
            {turns.length > 1 && <Turns turns={turns} />}
            {handledBy !== null && handledBy.handle !== me?.handle && (
              <p className="muted">Answered by {handledBy.displayName}.</p>
            )}
          </div>
        )}
      </Loaded>
      <CounterSheet
        offer={offer}
        priceCents={priceCents}
        isOpen={sheet === 'counter'}
        onClose={() => setSheet(undefined)}
      />
      <AcceptSheet offer={offer} isOpen={sheet === 'buy'} onClose={() => setSheet(undefined)} />
      {!isBuyer && itemId !== null && isHeld && (
        <Sold
          offer={offer}
          itemId={itemId}
          isOpen={sheet === 'sold'}
          onClose={() => {
            setSheet(undefined);
            asked.reload();
          }}
        />
      )}
    </Frame>
  );
}

/** Where the seller is now. */
function tableOf(listing: ListingPage | undefined): string | undefined {
  const isOn = ({ show }: ListingPage['booths'][number]) => Date.parse(show.startsAt) <= now();
  const number = listing?.booths.find(isOn)?.tableNumber;
  return number ? tableText(number) : undefined;
}

/** How many of the steps are done. */
function doneOf({ status, sale }: Offer): number {
  if (status !== 'accepted') return 1;
  switch (sale?.state) {
    case 'sold':
      return 3;
    case 'shipped':
    case 'delivered':
    case 'disputed':
      return 4;
    case 'completed':
      return 5;
    case 'reserved':
    case 'refunded':
    case 'cancelled':
    case undefined:
      return 2;
  }
}

/** The way to the present amount. */
function Turns({ turns }: { turns: readonly Offer[] }) {
  return (
    <section className="panel">
      <h2>So far</h2>
      <dl className="facts">
        {turns.map((turn) => {
          const { you, madeBy, other } = turn;
          const who = madeBy === you ? 'You' : you === 'buyer' ? 'They' : other.displayName;
          return (
            <div key={turn.id}>
              <dt>
                {who} {madeBy === 'buyer' ? 'offered' : 'asked'}, {timeText(turn.createdAt, now())}
              </dt>
              <dd>{amountText(turn)}</dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

interface SoldProps {
  offer: Offer;
  itemId: string;
  isOpen: boolean;
  onClose: () => void;
}

/** The buyer is at the table and pays. */
function Sold({ offer, itemId, isOpen, onClose }: SoldProps) {
  const shop = useShop();
  const isOneShop = useMe()?.sellers.length === 1;
  // Whoever works for several shops has this offer in one of them, and only the card says in which.
  const item = useAnswer('GET /v1/items/{itemId}', { path: { itemId } }).data;
  const sellerId = item?.sellerId ?? (isOneShop ? shop?.sellerId : undefined);
  if (sellerId === undefined) return null;
  const { photo, askingPriceCents: priceCents, title } = offer;
  return (
    <SoldSheet
      sold={{ item: { itemId }, sellerId, name: item ?? title, photo, priceCents }}
      offer={offer}
      isOpen={isOpen}
      onClose={onClose}
    />
  );
}
