'use client';
import './deals.css';

import { useState } from 'react';

import { now } from '../../api/clock.ts';
import type { ListingPage, Offer } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { IconButton } from '../../parts/Button.tsx';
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
import { offerState } from '../../text/states.ts';
import { SoldSheet } from '../stock/SoldSheet.tsx';
import { AcceptSheet } from './AcceptSheet.tsx';
import { CounterSheet } from './CounterSheet.tsx';
import { hasAnswers, OfferBar, type OfferSheetName, useAnswers } from './OfferBar.tsx';
import { OfferTurns } from './OfferTurns.tsx';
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
  const { you, other, itemId, status, channel, hold, sale } = offer;
  const isBuyer = you === 'buyer';
  const isOnline = channel === 'online';
  const payments = usePayments();
  const me = useMe();
  const [sheet, setSheet] = useState<OfferSheetName>();
  const answers = useAnswers();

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

  const isOpen = status === 'open';
  /** What began before payments were switched off can only end. */
  const isStuck = isOpen && isOnline && !payments;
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
      bar={hasAnswers(offer) && <OfferBar offer={offer} by={answers} onOpen={setSheet} />}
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
            {Object.values(answers).map(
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
            {turns.length > 1 && <OfferTurns turns={turns} />}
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
      {!isBuyer && itemId !== null && hold?.isActive && !isOnline && (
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
