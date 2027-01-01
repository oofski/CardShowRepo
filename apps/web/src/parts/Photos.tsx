'use client';
import { useRef, useState } from 'react';

import type { Cut } from '../api/schema.ts';
import { IconButton } from './Button.tsx';
import { Chips } from './Chips.tsx';
import { Picture } from './Picture.tsx';

interface PhotosProps {
  photos: readonly { kind: 'front' | 'back' | 'other'; large: string; cut?: Cut }[];
  /** What is on them, for a screen reader. */
  name: string;
  /** Stands there while there is none, see numberOf(). */
  number?: string | undefined;
  /** Their links are too old. Load again what they came from. */
  onBroken?: () => void;
}

/** The photos of one card: to swipe, with a button for each side, and large after a tap. */
export function Photos({ photos, name, number, onBroken }: PhotosProps) {
  const line = useRef<HTMLDivElement>(null);
  const large = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(0);
  const [isNear, setNear] = useState(false);
  if (photos.length === 0)
    return <Picture className="photo-page" src={null} number={number} isNumberSaid />;

  const labels = photos.map(({ kind }, place) =>
    kind === 'front' ? 'Front' : kind === 'back' ? 'Back' : `Photo ${place + 1}`,
  );
  const show = (place: number) => {
    setIndex(place);
    const isCalm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    line.current?.children[place]?.scrollIntoView({
      behavior: isCalm ? 'auto' : 'smooth',
      block: 'nearest',
      inline: 'center',
    });
  };
  /** The one in the middle, after somebody has moved the line with a finger. */
  const look = () => {
    const { current } = line;
    if (current === null) return;
    const middle = current.scrollLeft + current.clientWidth / 2;
    const distances = [...current.children].map((child) => {
      const { offsetLeft, clientWidth } = child as HTMLElement; // all are buttons
      return Math.abs(offsetLeft - current.offsetLeft + clientWidth / 2 - middle);
    });
    setIndex(distances.indexOf(Math.min(...distances)));
  };
  const present = photos[index] ?? photos[0];
  return (
    <section aria-label="Photos">
      <div className="sides" ref={line} onScroll={look}>
        {photos.map((photo, place) => (
          <button
            key={labels[place]} // and not its link, which can be a new one for the same photo
            type="button"
            aria-label={`${labels[place]}, show it large`}
            onClick={() => {
              setIndex(place);
              setNear(false);
              large.current?.showModal();
            }}
          >
            <Picture
              src={photo.large}
              cut={photo.cut}
              alt={`${labels[place]} of ${name}`}
              onBroken={onBroken}
            />
          </button>
        ))}
      </div>
      {photos.length > 1 && (
        <Chips
          label="Side"
          isPlain
          isWrapped
          chips={labels.map((label, place) => ({
            label,
            isOn: place === index,
            onTap: () => show(place),
          }))}
        />
      )}
      {/* All of the picture, also what is around the card: whoever judges its edges sees them on the ground of the stage. */}
      <dialog
        className={present?.cut ? 'large staged' : 'large'}
        ref={large}
        aria-label={`${labels[index]} of ${name}`}
      >
        <IconButton icon="close" label="Close" onTap={() => large.current?.close()} />
        <button
          type="button"
          className={isNear ? 'near' : ''}
          aria-label={isNear ? 'Smaller' : 'Larger'}
          onClick={() => setNear(!isNear)}
        >
          <img src={present?.large} alt="" />
        </button>
      </dialog>
    </section>
  );
}
