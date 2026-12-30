import type { Answer } from '../api/call.ts';
import { Badge, CardBadges } from '../parts/Badge.tsx';
import { Icon } from '../parts/icons.tsx';
import { Price } from '../parts/Price.tsx';
import { cardName, numberOf } from '../text/card-name.ts';
import { placeText } from '../text/place.ts';
import { StillHeart } from './Shell.tsx';
import { Still, StillStyle } from './Still.tsx';

interface TilesProps {
  listings: Answer<'GET /v1/listings'>['listings'];
  now: number;
  payments: boolean;
  /** See <StillStyle>. */
  nonce: string | undefined;
}

/** As <CardTile> shows them, for somebody who has not followed any of them. */
export function Tiles({ listings, now, payments, nonce }: TilesProps) {
  return (
    <>
      <StillStyle
        nonce={nonce}
        cards={listings.map((one) => ({ photo: one.photo, number: numberOf(one) }))}
      />
      <ul className="grid">
        {listings.map((listing) => {
          const { line1, line2, line3 } = cardName(listing);
          return (
            <li key={listing.id} className="tile">
              <a href={`/items/${listing.id}`}>
                <div className="photo">
                  <Still photo={listing.photo} number={numberOf(listing)} />
                  {listing.isOnHold && <Badge kind="warn">On hold</Badge>}
                </div>
                <div className="body">
                  <CardBadges of={listing} />
                  <h2 className="name">{line1}</h2>
                  <p className="set">{line2}</p>
                  {line3 !== '' && <p className="kind">{line3}</p>}
                  <Price price={listing.price} />
                  <p className="where">
                    <Icon name="pin" />
                    {placeText(listing, now, payments)}
                  </p>
                </div>
              </a>
              <StillHeart />
            </li>
          );
        })}
      </ul>
    </>
  );
}
