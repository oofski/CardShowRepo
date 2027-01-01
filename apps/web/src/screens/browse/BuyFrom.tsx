'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import type { Answer, Input } from '../../api/call.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { Badge } from '../../parts/Badge.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Price } from '../../parts/Price.tsx';
import { cameBack } from '../../router.tsx';
import { numberOf } from '../../text/card-name.ts';

type Listing = Answer<'GET /v1/listings/{itemId}'>;
type Other = Answer<'GET /v1/listings'>['listings'][number];
type Search = NonNullable<Input<'GET /v1/listings'>['query']>;

const ROUTE = 'GET /v1/listings';
const SHOWN = 5;
/** Whoever only goes past, or opens what stands above it, needs no request for it. */
const STAYS_MS = 500;

/** What finds the same card in the same grade. undefined: this page says nothing about others. */
function sameAs({ card, sealedProduct, slab, visibility }: Listing): Search | undefined {
  if (visibility === 'teaser') return undefined; // its page has no price at all, also not that of another one
  if (sealedProduct) return { sealedProductId: sealedProduct.id };
  if (!card) return undefined;
  if (slab === null) return { cardId: card.id, raw: 'true' };
  if (slab.grade === null) return undefined; // nobody knows what it is worth
  return { cardId: card.id, grader: slab.grader, grade: slab.grade };
}

interface BuyFromProps {
  listing: Listing;
  /**
   * Where somebody finds another one. The page gives it: with an import of its own here, the build cuts what the first
   * page of the app loads into more files, and that page has no room for it.
   */
  placeOf: (other: Other) => string;
}

/** Who else has the same one, the cheapest first. It asks when somebody comes to its place, and few come so far. */
export default function BuyFrom({ listing, placeOf }: BuyFromProps) {
  const queries = useQueryClient();
  const same = sameAs(listing);
  // One more, because this one can be among them.
  const input = same && { query: { ...same, sort: 'price_low' as const, limit: SHOWN + 1 } };
  const place = useRef<HTMLElement>(null);
  // Whoever comes back from one of them is at the same place again, so it is there at once.
  const [isSeen, setSeen] = useState(
    () => cameBack() && queries.getQueryData([ROUTE, input]) !== undefined,
  );
  useEffect(() => {
    if (isSeen || place.current === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver((changes) => {
      clearTimeout(timer);
      // As in <More>: only the last one is true now.
      if (changes.at(-1)?.isIntersecting) timer = setTimeout(() => setSeen(true), STAYS_MS);
    });
    observer.observe(place.current);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [isSeen]);
  const { data } = useAnswer(ROUTE, (isSeen && input) || 'skip');
  const others = data?.listings.filter(({ id }) => id !== listing.id).slice(0, SHOWN) ?? [];
  return (
    <section className="buy-from stack tight" ref={place}>
      {others.length > 0 && (
        <>
          <h2>Buy from</h2>
          <ul className="rows">
            {others.map((other) => (
              <CardRow
                key={other.id}
                item={other.seller.displayName}
                photo={other.photo?.thumbnail ?? null}
                cut={other.photo?.cut}
                number={numberOf(other)}
                href={`/items/${other.id}`}
              >
                <span className="muted">@{other.seller.handle}</span>
                <span>{placeOf(other)}</span>
                {other.isOnHold && (
                  <span className="badges">
                    <Badge kind="warn">On hold</Badge>
                  </span>
                )}
                <Price price={other.price} />
              </CardRow>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
