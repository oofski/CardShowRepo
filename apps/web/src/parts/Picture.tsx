'use client';
import { type CSSProperties, useEffect, useRef, useState } from 'react';

import type { Cut } from '../api/schema.ts';
import { CutOut } from './Cut.tsx';

interface PictureProps {
  /** A link that is good for a while. null = there is none. */
  src: string | null | undefined;
  /** Where the card is on it, from the same answer as the link. */
  cut?: Cut | undefined;
  /** Empty when the name stands next to it. */
  alt?: string;
  className?: string;
  /** #136, which then stands large where the photo would be, above the words. See numberOf(). */
  number?: string | undefined;
  /** The words beside it have the number too, and nobody wants to hear it twice. */
  isNumberSaid?: boolean;
  /** What it says when there is no link. */
  why?: string;
  /** The link is too old. Load again what it came from. Called once, until a picture is there again. */
  onBroken?: (() => void) | undefined;
}

/**
 * A card as it stands on every page: no ground and no frame. Without a photo its number stands there, large and light, as in
 * a catalogue. The web server draws the same, see public/Still.tsx.
 */
export function Picture({
  src,
  cut,
  alt = '',
  className = '',
  number,
  isNumberSaid = false,
  why = 'No photo yet',
  onBroken,
}: PictureProps) {
  const [broken, setBroken] = useState<string>();
  const isTold = useRef(false);
  useEffect(() => {
    if (broken === undefined) return;
    // Perhaps only the connection was gone.
    const again = () => setBroken(undefined);
    addEventListener('online', again);
    return () => removeEventListener('online', again);
  }, [broken]);
  return (
    <span className={`stand ${className}`}>
      {!src || src === broken ? (
        // As large as it fits: the style knows how many letters it has.
        <span
          className="none"
          {...(number && { style: { '--letters': number.length } as CSSProperties })}
        >
          {number && <b aria-hidden={isNumberSaid || undefined}>{number}</b>}{' '}
          <small>{src ? 'No photo at the moment' : why}</small>
        </span>
      ) : (
        <CutOut cut={cut}>
          <img
            src={src}
            alt={alt}
            loading="lazy"
            decoding="async"
            draggable={false}
            onLoad={() => {
              isTold.current = false;
            }}
            onError={() => {
              setBroken(src);
              // A new link can be as broken as this one, and then it would never end.
              if (!isTold.current) onBroken?.();
              isTold.current = true;
            }}
          />
        </CutOut>
      )}
    </span>
  );
}
