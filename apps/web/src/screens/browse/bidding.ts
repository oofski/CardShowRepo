import type { Answer } from '../../api/call.ts';
import { useAnswer } from '../../api/use-answer.ts';

type Listing = Answer<'GET /v1/listings/{itemId}'>;
type Group = Answer<'GET /v1/cards/{cardId}/market'>['grades'][number];

/** The bids for one grade. For a box, and for cards without a slab, that is null. */
export const groupOf = (
  grades: readonly Group[],
  slab: { grader: string; grade: string | null } | null,
): Group | undefined =>
  grades.find((one) => one.slab?.grader === slab?.grader && one.slab?.grade === slab?.grade);

/**
 * What a bid from the page of this card would be about, and the most that others would pay for one like it. Both are
 * undefined without payments, and then nothing is asked for.
 */
export function useBidding({ card, sealedProduct, slab, price }: Listing, payments: boolean) {
  // A teaser says nothing about money, and a bid needs a grade or a barcode.
  const isPossible = payments && price.state !== 'coming_soon';
  const cardId = isPossible && slab?.grade && card?.id;
  const boxId = isPossible && sealedProduct?.upc && sealedProduct.id;
  const ofCard = useAnswer('GET /v1/cards/{cardId}/market', cardId ? { path: { cardId } } : 'skip');
  const ofBox = useAnswer('GET /v1/boxes/{boxId}/market', boxId ? { path: { boxId } } : 'skip');
  const market = ofCard.data ?? ofBox.data;
  const ofSlab = slab?.grade ? { grader: slab.grader, grade: slab.grade } : undefined;
  return {
    about:
      cardId && ofSlab ? { cardId, slab: ofSlab } : boxId ? { sealedProductId: boxId } : undefined,
    highestCents: market && groupOf(market.grades, slab)?.bids.highest[0]?.amountCents,
  };
}
