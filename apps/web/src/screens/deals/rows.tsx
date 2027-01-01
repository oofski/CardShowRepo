'use client';
import type { ReactNode } from 'react';

import { now } from '../../api/clock.ts';
import type { Cut, Offer, PublicSeller, Sale, Thread } from '../../api/schema.ts';
import { Picture } from '../../parts/Picture.tsx';
import { TimeLeft } from '../../parts/TimeLeft.tsx';
import { useNoPayments } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { numberOf } from '../../text/card-name.ts';
import { offerState, saleState, type State } from '../../text/states.ts';
import { dayText, timeText } from '../../text/times.ts';
import { amountOfOffer, amountOfSale } from './amounts.ts';
import { type DealSteps, stepsOfOffer, stepsOfSale } from './deal-steps.ts';
import { StepBar } from './StepBar.tsx';
import { type Deal, endOf } from './turns.ts';

/** Two people can have the same name, so the handle is always there. */
const Person = ({ person: { displayName, handle } }: { person: PublicSeller }) => (
  <span className="muted">
    {displayName} @{handle}
  </span>
);
const whole = ({ text, next }: State) => (next ? `${text} ${next}` : text);

interface DealRowProps {
  /** Offer · $385. Whoever looks through the list looks for that first. */
  amount: string;
  title: string | null;
  photo: string | null;
  cut: Cut | undefined;
  href: string;
  /** null = a buyer who paid at the table and whom the app does not know. */
  person: PublicSeller | null;
  /** How it is now, and after that until when, or on what day it was. */
  children: ReactNode;
  way: DealSteps | undefined;
}
/** Not a CardRow, because the amount comes before the name of the card. */
const DealRow = ({ amount, title, photo, cut, href, person, children, way }: DealRowProps) => (
  <li className="row">
    <Link className="row-main deal-row" href={href}>
      <Picture
        className="row-photo"
        src={photo}
        cut={cut}
        number={numberOf(title ?? '')}
        isNumberSaid
      />
      <span className="row-text">
        <b className="deal-amount">{amount}</b>
        <b>{title ?? 'A slab without a name'}</b>
        {person !== null && <Person person={person} />}
        <span>{children}</span>
      </span>
      {way && <StepBar {...way} />}
    </Link>
  </li>
);

export function OfferRow({ offer, onEnd }: { offer: Offer; onEnd: () => void }) {
  const { id, title, photo, photoCut, other, channel, sale } = offer;
  const hasNoPayments = useNoPayments();
  // Online the sale begins with the yes, and its page has all that follows.
  const hasSale = channel === 'online' && sale !== null;
  const state = offerState(offer, now());
  const end = endOf({ offer });
  return (
    <DealRow
      amount={amountOfOffer(offer)}
      title={title}
      photo={photo}
      cut={photoCut}
      href={hasSale ? `/deals/sales/${sale.id}` : `/deals/offers/${id}`}
      person={other}
      way={stepsOfOffer(offer, hasNoPayments)}
    >
      {hasSale ? whole(state) : state.text}
      {!hasSale && end !== null && (
        <>
          {' '}
          <span className="muted">
            <TimeLeft until={end} onEnd={onEnd} />
          </span>
        </>
      )}
    </DealRow>
  );
}

export function SaleRow({ sale }: { sale: Sale }) {
  const at = now();
  // The amount stands above, so the sentence does not say it once more.
  const said = whole(saleState({ ...sale, priceCents: undefined }, at));
  /** As long as somebody has to do something. Not while we look at it, or when a card must not be sent. */
  const saysUntil = sale.dueAt !== null && said.includes(timeText(sale.dueAt, at));
  return (
    <DealRow
      amount={amountOfSale(sale)}
      title={sale.item.title}
      photo={sale.item.photo}
      cut={sale.item.photoCut}
      href={`/deals/sales/${sale.id}`}
      person={sale.other}
      way={stepsOfSale(sale)}
    >
      {said} {!saysUntil && <span className="muted">{dayText(sale.soldAt, at)}</span>}
    </DealRow>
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
