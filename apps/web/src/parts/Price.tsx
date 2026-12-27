import type { Answer } from '../api/call.ts';
import { priceText } from '../text/money.ts';

type ListedPrice = Answer<'GET /v1/listings'>['listings'][number]['price'];

/** Of a listing, or `{ state: 'amount', cents }`. A teaser only ever says "Coming soon". */
export function Price({ price, isLarge = false }: { price: ListedPrice; isLarge?: boolean }) {
  const isAmount = price.state === 'amount' && price.cents !== null;
  return (
    <p className={`${isLarge ? 'price-page' : 'price'}${isAmount ? '' : ' words'}`}>
      {priceText(price)}
    </p>
  );
}

/** The price of an own item, where null means "Ask me". */
export const askingPrice = (cents: number | null): ListedPrice =>
  cents === null ? { state: 'ask', cents } : { state: 'amount', cents };
