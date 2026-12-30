'use client';

import { Picture } from '../../parts/Picture.tsx';

interface StandProps {
  src: string | null | undefined;
  number: string | undefined;
  onBroken?: (() => void) | undefined;
}

/**
 * A card as it stands on Home: no ground and no frame. All cards of a row stand on one line that nobody draws. Without a
 * photo the number of the card stands there, large and light, as in a catalogue.
 */
export const Stand = ({ src, number, onBroken }: StandProps) => (
  <span className="home-stand">
    <Picture src={src} number={number} onBroken={onBroken} />
  </span>
);
