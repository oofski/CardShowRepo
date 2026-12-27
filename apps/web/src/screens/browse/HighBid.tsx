'use client';
import type { Answer } from '../../api/call.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { money } from '../../text/money.ts';
import { PlaceBid } from './PlaceBid.tsx';

type Listing = Answer<'GET /v1/listings/{itemId}'>;
type Group = Answer<'GET /v1/cards/{cardId}/market'>['grades'][number];

/** The bids for one grade. For a box, and for cards without a slab, that is null. */
export const groupOf = (
  grades: readonly Group[],
  slab: { grader: string; grade: string | null } | null,
): Group | undefined =>
  grades.find((one) => one.slab?.grader === slab?.grader && one.slab?.grade === slab?.grade);

/** What others would pay for one like this, next to its price. Only with payments on. */
export function HighBid({ listing, isOwn }: { listing: Listing; isOwn: boolean }) {
  const { card, sealedProduct, slab, price } = listing;
  // A teaser says nothing about money, and a bid needs a grade or a barcode.
  const isPossible = price.state !== 'coming_soon' && (slab?.grade || sealedProduct?.upc);
  const cardId = isPossible && card?.id;
  const boxId = isPossible && sealedProduct?.id;
  const ofCard = useAnswer('GET /v1/cards/{cardId}/market', cardId ? { path: { cardId } } : 'skip');
  const ofBox = useAnswer('GET /v1/boxes/{boxId}/market', boxId ? { path: { boxId } } : 'skip');
  const market = ofCard.data ?? ofBox.data;
  if (market === undefined) return null;
  const highest = groupOf(market.grades, slab)?.bids.highest[0];
  return (
    <div className="line start">
      {highest && <span className="bid">High bid {money(highest.amountCents)}</span>}
      {!isOwn && cardId && slab?.grade && (
        <PlaceBid about={{ cardId, slab: { grader: slab.grader, grade: slab.grade } }} />
      )}
      {!isOwn && boxId && <PlaceBid about={{ sealedProductId: boxId }} />}
    </div>
  );
}
