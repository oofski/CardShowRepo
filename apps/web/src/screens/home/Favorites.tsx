'use client';
import type { Offer } from '../../api/schema.ts';
import { Price } from '../../parts/Price.tsx';
import { usePayments } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { cardName, copyName } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { tableText } from '../../text/place.ts';
import { isOn } from '../browse/card-state.ts';
import { useChosenShow } from '../browse/the-show.ts';
import { copiesText, marketText, moveOf, numberOf, type Watched } from './moves.ts';
import { Stand } from './Stand.tsx';
import { Title } from './Title.tsx';
import { useHasColumns } from './Waits.tsx';

interface FavoritesProps {
  follows: readonly Watched[];
  /** What is on hold for this person, by the id of the card. */
  held: ReadonlyMap<string, Offer>;
  isFirst: boolean;
  onBroken: () => void;
}

/**
 * The market of what somebody watches, what has moved most first. Each is one copy of one shop: the large price, and what it
 * was, are those of this copy, and "for sale" are all copies in its grade.
 */
export function Favorites({ follows, held, isFirst, onBroken }: FavoritesProps) {
  const payments = usePayments();
  const hasColumns = useHasColumns();
  const [atShow] = useChosenShow();
  const all = follows.map((follow) => {
    const { listing, market } = follow;
    const here = listing?.booths.filter(isOn) ?? [];
    return {
      follow,
      booth: here.find(({ show }) => show.id === atShow) ?? here[0],
      highBid: payments ? (market?.highestBidCents ?? null) : null,
      offer: listing ? held.get(listing.id) : undefined,
    };
  });
  // A row without anything in it is not there. A gap has words only beside cards that do have it.
  const rows = {
    booth: all.some(({ booth }) => booth !== undefined),
    sale: all.some(({ follow }) => (follow.market?.copies ?? 0) > 0),
    bid: all.some(({ highBid }) => highBid !== null),
  };
  return (
    <section className="home-favorites">
      <Title isFirst={isFirst} end={<Link href="/watching">See all</Link>}>
        Your favorites
      </Title>
      <ol className={hasColumns ? 'columns' : undefined}>
        {all.map((one) => (
          <Favorite
            key={one.follow.id}
            {...one}
            rows={hasColumns ? rows : undefined}
            onBroken={onBroken}
          />
        ))}
      </ol>
    </section>
  );
}

type Booth = NonNullable<Watched['listing']>['booths'][number];
const placeOf = ({ tableNumber }: Booth) =>
  tableNumber === null ? 'At the show' : tableText(tableNumber);

interface FavoriteProps {
  follow: Watched;
  booth: Booth | undefined;
  highBid: number | null;
  offer: Offer | undefined;
  /** Which rows of facts there are, only where the cards stand beside each other. */
  rows: { booth: boolean; sale: boolean; bid: boolean } | undefined;
  onBroken: () => void;
}

function Favorite({ follow, booth, highBid, offer, rows, onBroken }: FavoriteProps) {
  const { listing, market, itemTitle } = follow;
  if (listing === null) return <Gone title={itemTitle} />;
  const move = moveOf(follow, offer !== undefined);
  // What the two have agreed on, and not what everybody else would pay.
  const price = offer ? { state: 'amount' as const, cents: offer.amountCents } : listing.price;
  const copy = copyName(listing);
  const facts = rows ? '' : marketText(market, highBid !== null);
  return (
    <li className="home-favorite">
      <Link className="home-card" href={`/items/${listing.id}`}>
        <Stand src={listing.photo?.thumbnail} number={numberOf(listing)} onBroken={onBroken} />
        <span className="home-names">
          <b className="home-name">{cardName(listing).line1}</b>
          <span className="muted">
            {[copy, !rows && booth && placeOf(booth)].filter(Boolean).join(', ')}
          </span>
        </span>
        <span className="home-price">
          <Price price={price} />
          {move && <span className={`home-move ${move.kind}`}>{move.text}</span>}
        </span>
        {facts !== '' && <span className="home-facts muted">{facts}</span>}
      </Link>
      {rows && (
        <dl>
          {rows.booth && (
            <Fact name="At the show" none="Not here">
              {booth && <Link href={`/booths/${booth.id}`}>{placeOf(booth)}</Link>}
            </Fact>
          )}
          {rows.sale && (
            <Fact name="For sale" none="None now">
              {market && market.copies > 0 && copiesText(market)}
            </Fact>
          )}
          {rows.bid && (
            <Fact name="High bid" none="No bids yet">
              {highBid !== null && <span className="home-bid">{money(highBid)}</span>}
            </Fact>
          )}
        </dl>
      )}
    </li>
  );
}

/** The words stand in the first column only. In the others a screen reader has them. */
const Fact = ({
  name,
  none,
  children,
}: {
  name: string;
  none: string;
  children: React.ReactNode;
}) => (
  <div>
    <dt>{name}</dt>
    <dd>{children || <span className="muted">{none}</span>}</dd>
  </div>
);

/** It says nothing about itself any more, so there is no page to open. Watching has the way to take it off. */
const Gone = ({ title }: { title: string | null }) => (
  <li className="home-favorite">
    <div className="home-card">
      <Stand src={null} number={/#[^\s,]+/.exec(title ?? '')?.[0]} />
      <span className="home-names">
        <b className="home-name">{title ?? 'A card'}</b>
        <span className="muted">Not for sale any more</span>
      </span>
    </div>
  </li>
);
