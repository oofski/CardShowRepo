'use client';
import './card.css';

import { type CSSProperties, lazy, type ReactNode, Suspense } from 'react';

import type { Answer } from '../../api/call.ts';
import { now } from '../../api/clock.ts';
import { loadLater } from '../../later.ts';
import { CardBadges } from '../../parts/Badge.tsx';
import { Button } from '../../parts/Button.tsx';
import { GraderLink } from '../../parts/GraderLink.tsx';
import { useFollow } from '../../parts/Heart.tsx';
import { Icon } from '../../parts/icons.tsx';
import { PersonLine } from '../../parts/PersonLine.tsx';
import { Photos } from '../../parts/Photos.tsx';
import { Price } from '../../parts/Price.tsx';
import { usePayments, useSide } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { cardName, gradeText, numberOf, SPORT_NAMES } from '../../text/card-name.ts';
import { money, priceText } from '../../text/money.ts';
import { placeText } from '../../text/place.ts';
import { collectionHref } from '../collection/words.ts';
import { useBidding } from './bidding.ts';
import { offerNote } from './card-state.ts';
import { Place } from './Place.tsx';
import { PlaceBid } from './PlaceBid.tsx';
import { SeeMarket } from './SeeMarket.tsx';
import { type OneGrade, SoldPrices } from './SoldPrices.tsx';

type Listing = Answer<'GET /v1/listings/{itemId}'>;

// Comes a moment later: it is far below what somebody looks at first.
const BuyFrom = lazy(() => loadLater(() => import('./BuyFrom.tsx')));

interface AboutCardProps {
  listing: Listing;
  /** Of a shop that this person works for. */
  isOwn: boolean;
  /** This person has an open offer for it. Then the button of the page says how it stands. */
  hasOffer: boolean;
  /** The button of the page, when it stands below the price and not in a bar. */
  main: ReactNode;
  /** Opens the form that puts others like this one on the want list. */
  onAlert: () => void;
  /** Opens the form for a message to the seller. */
  onMessage: () => void;
  onBroken: () => void;
}

/** Everything about one card, from its photos to what others have paid. */
export function AboutCard({
  listing,
  isOwn,
  hasOffer,
  main,
  onAlert,
  onMessage,
  onBroken,
}: AboutCardProps) {
  const payments = usePayments();
  const isSeller = useSide() === 'seller';
  const { line1, line2, line3, spoken } = cardName(listing);
  const { card, seller, slab, photos } = listing;
  const { isOn: isFollowed } = useFollow({ itemId: listing.id });
  const grade = gradeOf(slab);
  const { about, highestCents } = useBidding(listing, payments);
  // The highest bid comes a moment later. The size of the amounts leaves room for it from the start, see card.css.
  const letters = about && ({ '--letters': priceText(listing.price).length } as CSSProperties);
  const note = isOwn || hasOffer ? undefined : offerNote(listing, payments, isFollowed);
  return (
    <div className="about-card stack">
      <div className="about-top stack">
        <Photos name={spoken} photos={photos} number={numberOf(listing)} onBroken={onBroken} />
        <div className="stack">
          <section>
            <CardBadges of={listing} />
            <h2 className="page-name">{line1}</h2>
            <p className="muted">{[line2, line3].filter(Boolean).join(' · ')}</p>
            <div className="line price-line" style={letters}>
              <div>
                {about && <span className="price-label">Price</span>}
                <Price price={listing.price} isLarge />
              </div>
              {highestCents !== undefined && (
                <p>
                  <span className="price-label">High bid</span>{' '}
                  <span className="price-page bid">{money(highestCents)}</span>
                </p>
              )}
            </div>
            {listing.watchers !== undefined && (
              <p className="watching">
                <Icon name="heart" />
                {listing.watchers} people are watching
              </p>
            )}
            {note && <p>{note}</p>}
            <div className="card-buttons">
              {main}
              {about && !isOwn && <PlaceBid about={about} kind="second" />}
              {card && (
                <Button kind="second" icon="bell" onTap={onAlert}>
                  Add price alert
                </Button>
              )}
              <SeeMarket item={listing} />
            </div>
          </section>
          <Place listing={listing} />
          <section className="panel">
            <PersonLine person={seller} href={`/sellers/${seller.handle}`}>
              <div className="seller-buttons">
                {!isOwn && (
                  <Button kind="second" onTap={onMessage}>
                    Message seller
                  </Button>
                )}
                <Button href={`/sellers/${seller.handle}`}>See all cards</Button>
              </div>
            </PersonLine>
            {seller.hasCollection && (
              <Link className="out" href={collectionHref(seller.handle)}>
                See the collection of this seller
              </Link>
            )}
          </section>
          {card && <Details listing={listing} />}
        </div>
      </div>
      <div className="about-more stack">
        {card && (
          <SoldPrices
            cardId={card.id}
            copy={grade ?? {}}
            chart={grade && { grade, hasAlert: true }}
          />
        )}
        <Suspense fallback={null}>
          <BuyFrom listing={listing} placeOf={(other) => placeText(other, now(), payments)} />
        </Suspense>
        {!isSeller && <Button href={productHref(listing)}>Others like this one</Button>}
      </div>
    </div>
  );
}

/** Undefined for a slab without a grade: nobody knows then which sales are about one like it. */
function gradeOf(slab: Listing['slab']): OneGrade | undefined {
  if (slab === null) return { raw: 'true' };
  return slab.grade === null ? undefined : { grader: slab.grader, grade: slab.grade };
}

function Details({ listing: { card, slab, serial } }: { listing: Listing }) {
  const facts = [
    ['Grade', gradeText(slab) ?? 'Not graded'],
    ['Sport', card && card.sport !== 'other' ? SPORT_NAMES[card.sport] : null],
    ['Certificate number', slab?.certNumber],
    ['Serial number', serial],
    ['Rookie card', card?.isRookie ? 'Yes' : null],
    ['Autograph', card?.isAutograph ? 'Yes' : null],
  ].filter(([, value]) => Boolean(value));
  return (
    <section className="panel stack tight">
      <h2>Details</h2>
      <dl className="facts">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {slab?.certNumber && (
        <>
          <GraderLink grader={slab.grader} certNumber={slab.certNumber} />
          <p className="hint">
            A number that fits is no proof: fakes copy real numbers. Compare the photo.
          </p>
        </>
      )}
    </section>
  );
}

/** Every copy of the same card or box. */
export const productHref = ({
  card,
  sealedProduct,
}: Pick<Listing, 'card' | 'sealedProduct'>): string =>
  card ? `/cards/${card.id}` : `/boxes/${sealedProduct?.id}`;
