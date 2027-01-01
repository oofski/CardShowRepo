'use client';
import type { ReactNode } from 'react';

import type { Cut } from '../api/schema.ts';
import { Link } from '../router.tsx';
import { cardName, numberOf } from '../text/card-name.ts';
import { type Badged, CardBadges } from './Badge.tsx';
import { Picture } from './Picture.tsx';

interface CardRowProps {
  /** A listing, an own item or `{ card }`. Or a title that the API gave as one text, as offers and sales have it. */
  item: Badged | string;
  /** The small one. Left out where there is never a photo, such as in the catalog. */
  photo?: string | null;
  /** Where the card is on it, from the same answer. */
  cut?: Cut | undefined;
  /** Of the card, when `item` is the name of something else: a shop that has the card of this page too. See numberOf(). */
  number?: string | undefined;
  /** The grade and so on. */
  hasBadges?: boolean;
  /** Below the name: a price, a state, the other person. */
  children?: ReactNode;
  /** At the end: one small button. */
  end?: ReactNode;
  /** The whole row opens a page, or does something, such as choosing this card. */
  href?: string;
  onTap?: () => void;
}

/** A card in a list of lines. It stands in a <ul className="rows">. */
export function CardRow({
  item,
  photo,
  cut,
  number,
  hasBadges = false,
  children,
  end,
  href,
  onTap,
}: CardRowProps) {
  const name = typeof item === 'string' ? { line1: item, line2: '', line3: '' } : cardName(item);
  const inside = (
    <>
      {photo !== undefined && (
        <Picture
          className="row-photo"
          src={photo}
          cut={cut}
          number={number ?? numberOf(item)}
          isNumberSaid
        />
      )}
      <span className="row-text">
        {hasBadges && typeof item !== 'string' && <CardBadges of={item} />}
        <b>{name.line1}</b>
        {name.line2 !== '' && <span className="muted">{name.line2}</span>}
        {name.line3 !== '' && <span className="row-kind">{name.line3}</span>}
        {children}
      </span>
    </>
  );
  return (
    <li className="row">
      {href !== undefined ? (
        <Link className="row-main" href={href}>
          {inside}
        </Link>
      ) : onTap !== undefined ? (
        <button type="button" className="row-main" onClick={onTap}>
          {inside}
        </button>
      ) : (
        <div className="row-main">{inside}</div>
      )}
      {end}
    </li>
  );
}
