import type { Grader } from '@app/domain';

import { Button } from '../../parts/Button.tsx';
import { useSide } from '../../person.tsx';
import { addressWith } from './filters.ts';

interface SeeMarketProps {
  item: {
    card: { id: string } | null;
    sealedProduct: { id: string } | null;
    slab: { grader: Grader; grade: string | null } | null;
  };
}

/** To the page of this card or box for a seller, in the grade of this copy (D78). Nothing for whoever buys. */
export function SeeMarket({ item: { card, sealedProduct, slab } }: SeeMarketProps) {
  const isSeller = useSide() === 'seller';
  const path = card ? `/cards/${card.id}` : sealedProduct && `/boxes/${sealedProduct.id}`;
  if (!isSeller || path === null) return null;
  const grade = slab
    ? { grader: slab.grader, ...(slab.grade !== null && { grade: slab.grade }) }
    : { raw: 'true' as const };
  return (
    <Button kind="second" icon="chart" href={addressWith(path, card ? grade : {})}>
      See the market
    </Button>
  );
}
