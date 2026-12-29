'use client';
import './buy-from.css';

import { lazy, Suspense } from 'react';

import type { Answer } from '../../api/call.ts';
import { now } from '../../api/clock.ts';
import { loadLater } from '../../later.ts';
import { CardBadges } from '../../parts/Badge.tsx';
import { Button } from '../../parts/Button.tsx';
import { GraderLink } from '../../parts/GraderLink.tsx';
import { useFollow } from '../../parts/Heart.tsx';
import { PersonLine } from '../../parts/PersonLine.tsx';
import { Photos } from '../../parts/Photos.tsx';
import { Price } from '../../parts/Price.tsx';
import { usePayments } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { cardName, gradeText } from '../../text/card-name.ts';
import { placeText } from '../../text/place.ts';
import { collectionHref } from '../collection/words.ts';
import { offerNote } from './card-state.ts';
import { HighBid } from './HighBid.tsx';
import { Place } from './Place.tsx';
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
  onBroken: () => void;
}

/** Everything about one card, from its photos to what others have paid. */
export function AboutCard({ listing, isOwn, hasOffer, onBroken }: AboutCardProps) {
  const payments = usePayments();
  const { line1, line2, line3, spoken } = cardName(listing);
  const { card, seller, slab, photos } = listing;
  const { isOn: isFollowed } = useFollow({ itemId: listing.id });
  const grade = gradeOf(slab);
  const note = isOwn || hasOffer ? undefined : offerNote(listing, payments, isFollowed);
  return (
    <div className="about-card stack">
      <Photos name={spoken} photos={photos} onBroken={onBroken} />
      <div className="stack">
        <section>
          <CardBadges of={listing} />
          <h2 className="page-name">{line1}</h2>
          <p className="muted">{[line2, line3].filter(Boolean).join(' · ')}</p>
          <div className="line price-line">
            <Price price={listing.price} isLarge />
            {payments && <HighBid listing={listing} isOwn={isOwn} />}
          </div>
          {note && <p>{note}</p>}
        </section>
        <Place listing={listing} />
        <section className="panel">
          <PersonLine person={seller} href={`/sellers/${seller.handle}`}>
            <Button href={`/sellers/${seller.handle}`}>See all cards</Button>
          </PersonLine>
          {seller.hasCollection && (
            <Link className="out" href={collectionHref(seller.handle)}>
              See the collection of this seller
            </Link>
          )}
        </section>
        {card && <Details listing={listing} />}
        {card && (
          <SoldPrices
            cardId={card.id}
            copy={grade ?? {}}
            chart={grade && { grade, itemId: listing.id }}
          />
        )}
        <Suspense fallback={null}>
          <BuyFrom listing={listing} placeOf={(other) => placeText(other, now(), payments)} />
        </Suspense>
        <Button href={productHref(listing)}>Others like this one</Button>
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
    ['Number of the slab', slab?.certNumber],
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
