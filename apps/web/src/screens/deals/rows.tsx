'use client';
import type { ReactNode } from 'react';

import { now } from '../../api/clock.ts';
import type { Offer, PublicSeller, Sale, Thread } from '../../api/schema.ts';
import { CardRow } from '../../parts/CardRow.tsx';
import { TimeLeft } from '../../parts/TimeLeft.tsx';
import { Link } from '../../router.tsx';
import { money } from '../../text/money.ts';
import { offerState, saleState, type State } from '../../text/states.ts';
import { dayText, timeText } from '../../text/times.ts';
import { type Deal, endOf } from './turns.ts';

/** Two people can have the same name, so the handle is always there. */
const Person = ({ person: { displayName, handle } }: { person: PublicSeller }) => (
  <span className="muted">
    {displayName} @{handle}
  </span>
);
const whole = ({ text, next }: State) => (next ? `${text} ${next}` : text);

export function OfferRow({ offer, onEnd }: { offer: Offer; onEnd: () => void }) {
  const { id, title, photo, other, channel, sale } = offer;
  const state = offerState(offer, now());
  const isBought = channel === 'online' && sale !== null;
  const end = endOf({ offer });
  return (
    <CardRow
      item={title}
      photo={photo}
      href={isBought ? `/deals/sales/${sale.id}` : `/deals/offers/${id}`}
    >
      <Person person={other} />
      <span>{isBought ? whole(state) : state.text}</span>
      {!isBought && end !== null && (
        <span className="muted">
          <TimeLeft until={end} onEnd={onEnd} />
        </span>
      )}
    </CardRow>
  );
}

export function SaleRow({ sale }: { sale: Sale }) {
  const { id, you, item, other, priceCents, chargedCents, soldAt } = sale;
  return (
    <CardRow
      item={item.title ?? 'A slab without a name'}
      photo={item.photo}
      href={`/deals/sales/${id}`}
    >
      {other !== null && <Person person={other} />}
      <span className="muted">
        {/* A buyer compares it with their bank, so with the shipping that they paid. */}
        {money(you === 'buyer' ? chargedCents : priceCents)}, {dayText(soldAt, now())}
      </span>
      <span>{whole(saleState(sale, now()))}</span>
    </CardRow>
  );
}

export function DealRows({ deals, onEnd }: { deals: readonly Deal[]; onEnd: () => void }) {
  return (
    <ul className="rows">
      {deals.map((deal) =>
        'sale' in deal ? (
          <SaleRow key={deal.sale.id} sale={deal.sale} />
        ) : (
          <OfferRow key={deal.offer.id} offer={deal.offer} onEnd={onEnd} />
        ),
      )}
    </ul>
  );
}

/** The API says it like that: a conversation waits for whoever has not written the last message, if they can. */
export const isUnanswered = ({ lastMessage, you, canWrite }: Thread): boolean =>
  canWrite && lastMessage !== null && lastMessage.from !== you;

export function ThreadRow({ thread }: { thread: Thread }) {
  const { id, about, other, lastMessage } = thread;
  const isNew = isUnanswered(thread);
  const strong = (text: ReactNode) => (isNew ? <b>{text}</b> : <span>{text}</span>);
  return (
    <li className="row">
      <Link className="row-main" href={`/deals/messages/${id}`}>
        <span className="row-text">
          {isNew && <span className="sr">Not answered: </span>}
          {strong(
            <>
              {other.displayName} <span className="muted">@{other.handle}</span>
            </>,
          )}
          <span className="muted">{about}</span>
          {lastMessage !== null && (
            <span className="last">
              {strong(`${lastMessage.from === thread.you ? 'You: ' : ''}${lastMessage.body}`)}
            </span>
          )}
        </span>
        {lastMessage !== null && (
          <span className="muted when">{timeText(lastMessage.sentAt, now())}</span>
        )}
      </Link>
    </li>
  );
}
