'use client';
import { useEffect, useEffectEvent, useId, useMemo, useState } from 'react';

import { now } from '../../api/clock.ts';
import type { Offer } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import type { Item } from '../../offline/copy.ts';
import { Button } from '../../parts/Button.tsx';
import { usePayments } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { cardName, copyName } from '../../text/card-name.ts';
import { money, priceText } from '../../text/money.ts';
import { wantedText } from '../browse/wanted.ts';
import type { CardLook } from '../deals/CardLine.tsx';
import type { Line } from '../stock/stock.ts';
import { type Have, haveOf, leadFor, type Wanted } from './have.ts';
import { copiesHref, numberOf } from './moves.ts';
import { lookOf } from './Offers.tsx';
import { isSettled } from './Problems.tsx';
import { SellForBid } from './SellForBid.tsx';
import { Stand } from './Stand.tsx';
import { Title } from './Title.tsx';

const IN_VIEW = 3;
type Sport = NonNullable<Wanted['listing']['card']>['sport'];

/** The list of one sport has more cards than the one of all sports, so the page asks for what this shop sells most. */
const useWanted = (sport: Sport | undefined) =>
  useAnswer('GET /v1/cards/wanted', sport === undefined ? 'skip' : { query: { sport } });

/** What this shop has of it. Undefined while nobody knows. */
function useHave(
  forSale: readonly Line[],
  items: readonly Item[],
  payments: boolean,
): readonly Have[] | undefined {
  const sports = useMemo(() => {
    const counts = new Map<Sport, number>();
    for (const { item } of forSale) {
      const sport = item?.card?.sport;
      if (sport) counts.set(sport, (counts.get(sport) ?? 0) + 1);
    }
    return [...counts].sort(([, a], [, b]) => b - a).map(([sport]) => sport);
  }, [forSale]);
  const lists = [useWanted(sports[0]), useWanted(sports[1]), useWanted(sports[2])];
  const isKnown = lists.every((list, index) => sports[index] === undefined || isSettled(list));
  const [a, b, c] = lists.map(({ data }) => data?.cards);
  const minute = Math.floor(now() / 60_000) * 60_000;
  // The copies of a wanted card are looked for among all items, and a shop can have thousands.
  const have = useMemo(
    () =>
      haveOf(
        [a, b, c].flatMap((list) => list ?? []),
        items,
        { now: minute, payments },
      ),
    [a, b, c, items, minute, payments],
  );
  return isKnown ? have : undefined;
}

interface WantedHereProps {
  forSale: readonly Line[];
  items: readonly Item[];
  /** Everything that is not over, for all that the shop has. */
  offers: readonly Offer[];
  sellerId: string;
  /** Whether there is any, as soon as the page knows it. */
  onKnown: (isAny: boolean) => void;
  onOffer: (offer: Offer, card: CardLook) => void;
}

/** Cards of this shop that many people look for. How many is a step, and never who. Without any it is not there. */
export function WantedHere({ forSale, items, onKnown, ...list }: WantedHereProps) {
  const have = useHave(forSale, items, usePayments());
  const isAny = have && have.length > 0;
  const tell = useEffectEvent(onKnown);
  useEffect(() => {
    if (isAny !== undefined) tell(isAny);
  }, [isAny]);
  return isAny ? <HaveList have={have} {...list} /> : null;
}

function HaveList({
  have,
  offers,
  sellerId,
  onOffer,
}: Pick<WantedHereProps, 'offers' | 'sellerId' | 'onOffer'> & { have: readonly Have[] }) {
  const id = useId();
  const payments = usePayments();
  const [isOpen, setOpen] = useState(false);
  const shown = isOpen ? have : have.slice(0, IN_VIEW);
  // One request for all of them. The highest bids come first.
  const bids = useAnswer(
    'GET /v1/seller/bids',
    payments ? { query: { sellerId, limit: 100 } } : 'skip',
  ).data?.bids;
  const hasBids = payments && shown.some(({ wanted }) => wanted.highestBidCents !== null);
  return (
    <section
      className={hasBids ? 'desk-wide desk-have' : 'desk-wide desk-have no-bids'}
      aria-labelledby={id}
    >
      <Title
        className="desk-title"
        isFirst={false}
        end={have.length > shown.length && <Button onTap={() => setOpen(true)}>See all</Button>}
      >
        <span id={id}>You have what people want</span>
      </Title>
      <div className="desk-head" aria-hidden="true">
        <span>Card</span>
        <span>Wanted by</span>
        <span>You ask</span>
        {hasBids && <span>High bid</span>}
      </div>
      <ul>
        {shown.map((one) => {
          const { wanted, mine, item, price } = one;
          const lead = leadFor(one, offers, bids ?? [], { now: now(), payments });
          const name = cardName(item).line1;
          const about = <span className="sr">, {name}</span>;
          return (
            <li key={wanted.listing.id}>
              <Link className="home-card desk-card" href={`/inventory/${item.id}`}>
                <Stand
                  className="desk-stand"
                  src={item.photos.find(({ thumbnail }) => thumbnail)?.thumbnail}
                  number={numberOf(item)}
                />
                <span>
                  <b className="home-name">{name}</b>
                  <span className="muted">{copyName(item)}</span>
                </span>
              </Link>
              <dl>
                <div>
                  <dt>Wanted by</dt>
                  <dd>{wantedText(wanted)}</dd>
                </div>
                <div>
                  <dt>You ask</dt>
                  <dd>{price ? priceText(price) : <span className="muted">Not for sale</span>}</dd>
                </div>
                {hasBids && (
                  <div>
                    <dt>High bid</dt>
                    <dd className="desk-green">
                      {wanted.highestBidCents === null ? (
                        <span className="muted">No bids yet</span>
                      ) : (
                        money(wanted.highestBidCents)
                      )}
                    </dd>
                  </div>
                )}
              </dl>
              <div className="desk-act">
                {lead.what === 'accept' ? (
                  <Button onTap={() => onOffer(lead.offer, lookOf(lead.offer, item))}>
                    Offer {money(lead.offer.amountCents)} waiting{about}
                  </Button>
                ) : lead.what === 'sell' ? (
                  <SellForBid bid={lead.bid} mine={mine} name={name} />
                ) : (
                  <Button href={copiesHref(wanted.listing)}>See the market{about}</Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
