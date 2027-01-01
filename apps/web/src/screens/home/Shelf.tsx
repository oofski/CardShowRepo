'use client';
import { type ReactNode, useState } from 'react';

import type { Listing } from '../../api/schema.ts';
import { Button } from '../../parts/Button.tsx';
import { fromWidth } from '../../parts/Frame.tsx';
import { Heart } from '../../parts/Heart.tsx';
import { Picture } from '../../parts/Picture.tsx';
import { Price } from '../../parts/Price.tsx';
import { Link } from '../../router.tsx';
import { cardName, copyName, numberOf } from '../../text/card-name.ts';
import { Title } from './Title.tsx';

export interface Shown {
  listing: Listing;
  /** So many people want one like it, at least. Undefined for a card that is only new. */
  wantedBy?: number;
}

interface ShelfProps {
  cards: readonly Shown[];
  isFirst: boolean;
  onBroken: () => void;
}

/** As many as fill the rows. A phone has three beside each other, or two times two: the style takes the last one away. */
const IN_VIEW = { phone: 4, wide: 6 };
const useIsWide = fromWidth(640);
const NEWEST = '/cards?sort=newest';

const nameOf = ([first]: readonly Shown[]) =>
  first?.wantedBy === undefined ? 'New cards' : 'What people want';
const wantedText = (wantedBy: number) => `Wanted by ${wantedBy}+`;

/**
 * New cards are a list of their own. What people want has no other page, and there are 24 of them at most: so the rest of them
 * opens right here.
 */
function useAll(cards: readonly Shown[], few: number): { shown: readonly Shown[]; end: ReactNode } {
  const [isOpen, setOpen] = useState(false);
  if (cards[0]?.wantedBy === undefined) {
    return { shown: cards.slice(0, few), end: <Link href={NEWEST}>See all</Link> };
  }
  const isMore = !isOpen && cards.length > few;
  return {
    shown: isOpen ? cards : cards.slice(0, few),
    end: isMore && <Button onTap={() => setOpen(true)}>See all</Button>,
  };
}

/** Below what waits and what somebody watches: a short row of cards. */
export function Shelf({ cards, isFirst, onBroken }: ShelfProps) {
  const { shown, end } = useAll(cards, useIsWide() ? IN_VIEW.wide : IN_VIEW.phone);
  return (
    <section className="home-shelf">
      <Title isFirst={isFirst} end={end}>
        {nameOf(cards)}
      </Title>
      {/* Only where a tap brings the one that the style leaves out. */}
      <ul className={end ? 'whole-rows' : undefined}>
        {shown.map(({ listing, wantedBy }) => (
          <li key={listing.id}>
            <Link className="home-card" href={`/items/${listing.id}`}>
              <Picture
                src={listing.photo?.thumbnail}
                cut={listing.photo?.cut}
                number={numberOf(listing)}
                onBroken={onBroken}
              />
              <span>
                {wantedBy === undefined && <Price price={listing.price} />}
                <b className="home-name">{cardName(listing).line1}</b>
                <span className="muted">{copyName(listing)}</span>
                {wantedBy !== undefined && (
                  <span className="home-wanted">{wantedText(wantedBy)}</span>
                )}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What a new account and a stranger see: large cards, each with a heart. `below`: what a heart is for. */
export function Fresh({ cards, isFirst, onBroken, below }: ShelfProps & { below: string }) {
  const { shown, end } = useAll(cards, IN_VIEW.wide);
  const isWanted = cards[0]?.wantedBy !== undefined;
  return (
    <section className={isWanted ? 'home-fresh wanted' : 'home-fresh'}>
      <Title isFirst={isFirst} end={end} below={below}>
        {nameOf(cards)}
      </Title>
      <ul>
        {shown.map(({ listing, wantedBy }, index) => {
          const { line1, line2, line3, spoken } = cardName(listing);
          return (
            <li key={listing.id}>
              <Link className="home-card" href={`/items/${listing.id}`}>
                <span className="sr">{spoken}</span>
                <Picture
                  src={index === 0 ? listing.photo?.large : listing.photo?.thumbnail}
                  cut={listing.photo?.cut}
                  number={numberOf(listing)}
                  isNumberSaid
                  onBroken={onBroken}
                />
              </Link>
              <div className="home-buy">
                <Price price={listing.price} />
                <Heart target={{ itemId: listing.id }} name={spoken} isInTop />
              </div>
              <div className="home-names">
                <b className="home-name">{line1}</b>
                <span className="muted">{[line2, line3].filter(Boolean).join(' ')}</span>
                <b className="home-kind">{copyName(listing)}</b>
              </div>
              {wantedBy !== undefined && (
                <p className="home-wanted muted">{wantedText(wantedBy)}</p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
