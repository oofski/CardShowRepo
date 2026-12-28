'use client';
import { useState } from 'react';

import type { SaleDetail } from '../../api/schema.ts';
import { Button } from '../../parts/Button.tsx';
import { Icon } from '../../parts/icons.tsx';
import { ReportSheet } from '../browse/ReportSheet.tsx';
import { starsText } from './RatingSheet.tsx';

type Rating = NonNullable<SaleDetail['ratings']['yours']>;

/** What the two sides say about each other. Neither reads it before both have said something. */
export function SaleRatings({ sale: { you, ratings } }: { sale: SaleDetail }) {
  const [isReporting, setReporting] = useState(false);
  const { yours, theirs, hasOtherRated } = ratings;
  if (yours === null && !hasOtherRated) return null;
  const other = you === 'buyer' ? 'The seller' : 'The buyer';
  return (
    <section className="panel stack">
      <h2>Ratings</h2>
      {yours !== null && <Stars who="You" rating={yours} />}
      {theirs !== null ? (
        <>
          <Stars who={other} rating={theirs} />
          <Button onTap={() => setReporting(true)}>Report this rating</Button>
          <ReportSheet
            about={{ ratingId: theirs.id }}
            isOpen={isReporting}
            onClose={() => setReporting(false)}
          />
        </>
      ) : (
        <p className="muted">
          {hasOtherRated
            ? `${other} has rated. You read it once you have rated too.`
            : `${other} has not rated yet.`}
        </p>
      )}
    </section>
  );
}

function Stars({ who, rating: { stars, comment } }: { who: string; rating: Rating }) {
  return (
    <div>
      <p>
        {who}:{' '}
        <span className="rating">
          <Icon name="star" />
          {starsText(stars)}
        </span>
      </p>
      {comment !== null && <p className="quote">{comment}</p>}
    </div>
  );
}
