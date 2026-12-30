'use client';

import { Picture } from '../../parts/Picture.tsx';

interface StandProps {
  src: string | null | undefined;
  number: string | undefined;
  onBroken?: (() => void) | undefined;
  /** Of a page that wants it otherwise. */
  className?: string;
}

/**
 * A card as it stands on Home: no ground and no frame. All cards of a row stand on one line that nobody draws. Without a
 * photo the number of the card stands there, large and light, as in a catalogue.
 */
export const Stand = ({ src, number, onBroken, className = '' }: StandProps) => (
  <span className={`home-stand ${className}`}>
    <Picture src={src} number={number} onBroken={onBroken} />
  </span>
);
