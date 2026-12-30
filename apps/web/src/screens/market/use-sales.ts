import type { Answer, Input } from '../../api/call.ts';
import { type Asked, useAnswer } from '../../api/use-answer.ts';
import type { Slab } from './rules.ts';

const ROUTE = 'GET /v1/cards/{cardId}/sales-history';
export type History = Answer<typeof ROUTE>;
export type Range = Input<typeof ROUTE>['query']['range'];
export type Product = { cardId: string } | { sealedProductId: string };

/** What this card in this grade, or this box, was sold for. 'skip' asks for nothing. */
export function useSales(product: Product, slab: Slab, range: Range | 'skip'): Asked<History> {
  const ofCard = useAnswer(
    ROUTE,
    range !== 'skip' && 'cardId' in product
      ? {
          path: { cardId: product.cardId },
          query: { range, ...(slab ?? { raw: 'true' as const }) },
        }
      : 'skip',
  );
  const ofBox = useAnswer(
    'GET /v1/boxes/{boxId}/sales-history',
    range !== 'skip' && 'sealedProductId' in product
      ? { path: { boxId: product.sealedProductId }, query: { range } }
      : 'skip',
  );
  return 'cardId' in product ? ofCard : ofBox;
}
