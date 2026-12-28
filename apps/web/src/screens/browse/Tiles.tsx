'use client';
import type { Answer } from '../../api/call.ts';
import type { AskedList } from '../../api/use-answer.ts';
import { CardTile } from '../../parts/CardTile.tsx';
import { More } from '../../parts/More.tsx';

type Page = Answer<'GET /v1/listings'>;
type Listing = Page['listings'][number];

/** Cards side by side. */
export function Tiles({ listings }: { listings: readonly Listing[] }) {
  // A card that has moved in its order meanwhile can come with two pages.
  const once = new Map(listings.map((listing) => [listing.id, listing]));
  return (
    <ul className="grid">
      {[...once.values()].map((listing) => (
        <CardTile key={listing.id} listing={listing} />
      ))}
    </ul>
  );
}

/** All pages of a search so far, and the next one before somebody comes to the end. */
export function FoundCards({ list }: { list: AskedList<Page> }) {
  return (
    <>
      <Tiles listings={(list.data ?? []).flatMap(({ listings }) => listings)} />
      <More list={list} />
    </>
  );
}
