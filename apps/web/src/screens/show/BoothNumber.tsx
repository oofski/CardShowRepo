'use client';
import type { CSSProperties } from 'react';

import { tableParts } from '../../text/place.ts';

/** The number as it hangs in the hall. A screen reader gets the word before it, and "214-216" or "Lobby" is smaller. */
export function BoothNumber({ tableNumber }: { tableNumber: string | null }) {
  if (tableNumber === null) return <span className="show-number" />;
  const { word, number } = tableParts(tableNumber);
  // It can break after a hyphen or a space, and never inside of a word.
  const longest = Math.max(...number.split(/(?<=-)|\s/).map(({ length }) => length));
  const style = { '--letters': longest, '--all': number.length } as CSSProperties;
  const size = number.length > 4 ? ' long' : number.startsWith('1') ? ' one' : '';
  return (
    <span className={`show-number${size}`} style={style}>
      {word !== '' && <span className="sr">{word} </span>}
      {number}
    </span>
  );
}

/** Booth 14, Second Row Cards. For a screen reader. */
export const spokenBooth = (tableNumber: string | null, shop: string): string => {
  if (tableNumber === null) return shop;
  const { word, number } = tableParts(tableNumber);
  return `${word === '' ? number : `${word} ${number}`}, ${shop}`;
};
