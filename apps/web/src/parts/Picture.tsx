'use client';
import { useState } from 'react';

interface PictureProps {
  /** A link that is good for a while. null = there is none. */
  src: string | null | undefined;
  /** Empty when the name stands next to it. */
  alt?: string;
  className?: string;
  /** The link is too old. Load again what it came from, once. */
  onBroken?: (() => void) | undefined;
}

/** A photo of a card, or a word in its place. */
export function Picture({ src, alt = '', className = '', onBroken }: PictureProps) {
  const [broken, setBroken] = useState<string>();
  if (!src || src === broken) {
    return (
      <div className={`${className} none`}>{src ? 'No photo at the moment' : 'No photo yet'}</div>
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
      onError={() => {
        setBroken(src);
        onBroken?.();
      }}
    />
  );
}
