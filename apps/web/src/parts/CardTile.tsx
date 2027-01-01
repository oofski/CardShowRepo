'use client';
import type { Answer } from '../api/call.ts';
import { now } from '../api/clock.ts';
import { usePayments } from '../person.tsx';
import { Link } from '../router.tsx';
import { cardName, numberOf } from '../text/card-name.ts';
import { placeText } from '../text/place.ts';
import { Badge, CardBadges } from './Badge.tsx';
import { Heart } from './Heart.tsx';
import { Picture } from './Picture.tsx';
import { Price } from './Price.tsx';

type Listing = Answer<'GET /v1/listings'>['listings'][number];

/** One card of many. It stands in a <ul className="grid">. */
export function CardTile({ listing }: { listing: Listing }) {
  const payments = usePayments();
  const { line1, line2, line3, spoken } = cardName(listing);
  return (
    <li className="tile">
      <Link href={`/items/${listing.id}`}>
        <div className="photo">
          <Picture
            src={listing.photo?.thumbnail}
            cut={listing.photo?.cut}
            number={numberOf(listing)}
            isNumberSaid
          />
          {listing.isOnHold && <Badge kind="warn">On hold</Badge>}
        </div>
        <div className="body">
          <CardBadges of={listing} />
          <h2 className="name">{line1}</h2>
          <p className="set">{line2}</p>
          {line3 !== '' && <p className="kind">{line3}</p>}
          <Price price={listing.price} />
          <p className="where">{placeText(listing, now(), payments)}</p>
        </div>
      </Link>
      <Heart target={{ itemId: listing.id }} name={spoken} />
    </li>
  );
}
