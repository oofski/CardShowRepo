'use client';
import { useQueryClient } from '@tanstack/react-query';

import type { Answer } from '../../api/call.ts';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { NotHere } from '../../parts/NotHere.tsx';
import { productHref } from './AboutCard.tsx';

type Listing = Answer<'GET /v1/listings/{itemId}'>;

/** From the list where somebody has tapped it, which is older than the sale. */
function useKnown(id: string) {
  const queries = useQueryClient();
  const pagesOf = <R extends 'GET /v1/listings' | 'GET /v1/follows' | 'GET /v1/wants/matches'>(
    route: R,
  ) =>
    queries
      .getQueriesData<Answer<R> | { pages: Answer<R>[] }>({ queryKey: [route] })
      .flatMap(([, found]) => (found === undefined ? [] : 'pages' in found ? found.pages : found));
  const listings = [
    ...pagesOf('GET /v1/listings').flatMap((page) => page.listings),
    ...pagesOf('GET /v1/follows').flatMap(({ follows }) => follows.map(({ listing }) => listing)),
    ...pagesOf('GET /v1/wants/matches').flatMap(({ matches }) =>
      matches.map(({ listing }) => listing),
    ),
  ];
  return listings.find((listing) => listing?.id === id);
}

/** In place of a card that was sold or taken down. `last`: what was on the page until now. */
export function Gone({ id, last }: { id: string; last: Listing | undefined }) {
  const listed = useKnown(id);
  const known = last ?? listed;
  // One that was in a list a moment ago is of this world, also while testing.
  const Missing = known ? Empty : NotHere;
  return (
    <Frame title="Card" back="/cards">
      <Missing text="This card is not for sale any more.">
        {known && (
          <Button kind="main" href={productHref(known)}>
            Look for others
          </Button>
        )}
        <Button kind="second" href="/cards">
          All cards
        </Button>
      </Missing>
    </Frame>
  );
}
