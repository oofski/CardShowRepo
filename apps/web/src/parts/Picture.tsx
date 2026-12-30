'use client';
import { type CSSProperties, useEffect, useRef, useState } from 'react';

interface PictureProps {
  /** A link that is good for a while. null = there is none. */
  src: string | null | undefined;
  /** Empty when the name stands next to it. */
  alt?: string;
  className?: string;
  /** #136, which then stands large where the photo would be, above the words. */
  number?: string | undefined;
  /** The link is too old. Load again what it came from. Called once, until a picture is there again. */
  onBroken?: (() => void) | undefined;
}

/** A photo of a card, or a word in its place. */
export function Picture({ src, alt = '', className = '', number, onBroken }: PictureProps) {
  const [broken, setBroken] = useState<string>();
  const isTold = useRef(false);
  useEffect(() => {
    if (broken === undefined) return;
    // Perhaps only the connection was gone.
    const again = () => setBroken(undefined);
    addEventListener('online', again);
    return () => removeEventListener('online', again);
  }, [broken]);
  if (!src || src === broken) {
    const words = src ? 'No photo at the moment' : 'No photo yet';
    // As large as it fits: the style knows how many letters it has.
    const style = { '--letters': number?.length } as CSSProperties;
    return (
      <div className={`${className} none`} {...(number && { style })}>
        {number ? (
          <>
            <b>{number}</b> <small>{words}</small>
          </>
        ) : (
          words
        )}
      </div>
    );
  }
  return (
    <img
      className={className}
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
  );
}
