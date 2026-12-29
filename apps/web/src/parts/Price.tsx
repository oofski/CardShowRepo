import type { Answer } from '../api/call.ts';
import { priceText } from '../text/money.ts';

type ListedPrice = Answer<'GET /v1/listings'>['listings'][number]['price'];

/** Of a listing, or `{ state: 'amount', cents }`. A teaser only ever says "Coming soon". */
export function Price({ price, isLarge = false }: { price: ListedPrice; isLarge?: boolean }) {
  const text = priceText(price);
  const isAmount = price.state === 'amount' && price.cents !== null;
  // A tile has no room for a large $1,289,999.50, so it is as small as words. $9,999.50 is in between.
  const size = !isAmount || text.length > 11 ? ' words' : text.length >= 9 ? ' long' : '';
  return <p className={`${isLarge ? 'price-page' : 'price'}${size}`}>{text}</p>;
}

/** The price of an own item, where null means "Ask me". */
export const askingPrice = (cents: number | null): ListedPrice =>
  cents === null ? { state: 'ask', cents } : { state: 'amount', cents };
