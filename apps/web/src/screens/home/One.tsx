'use client';
import type { ReactNode } from 'react';

import type { Listing } from '../../api/schema.ts';
import { Price } from '../../parts/Price.tsx';
import { cardName } from '../../text/card-name.ts';
import { Link } from '../../router.tsx';
import { aboutText, numberOf } from './moves.ts';
import { Stand } from './Stand.tsx';
import { Title } from './Title.tsx';

interface OneProps {
  title: string;
  isFirst: boolean;
  listing: Listing;
  /** What there is to say about the price. */
  says?: ReactNode;
  /** One or two buttons. */
  children: ReactNode;
  onBroken: () => void;
}

/** One card alone: it is as large as it can be, and stands beside its words. */
export function One({ title, isFirst, listing, says, children, onBroken }: OneProps) {
  const { line1, spoken } = cardName(listing);
  return (
    <section className="home-one">
      <Title isFirst={isFirst}>{title}</Title>
      <Link className="home-card" href={`/items/${listing.id}`}>
        <span className="sr">{spoken}</span>
        <Stand src={listing.photo?.large} number={numberOf(listing)} onBroken={onBroken} />
      </Link>
      <div>
        <p className="home-one-name">{line1}</p>
        <p className="muted">{aboutText(listing)}</p>
        <Price price={listing.price} isLarge />
        {says}
        <p className="muted">{listing.seller.displayName}</p>
        <div className="home-does">{children}</div>
      </div>
    </section>
  );
}
