'use client';
import { useState } from 'react';

import { useSend } from '../../api/use-send.ts';
import { useIsHere } from '../../here.ts';
import type { Item } from '../../offline/copy.ts';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import './capture.css';
import { notesOf, type Photo, SIDE_NAMES, type Way, waysOf } from './photo-text.ts';

const WAYS: Record<Way, string> = {
  corners: 'Set the corners',
  confirm: 'Yes, I compared it',
  number: 'Correct the number',
  again: 'Take it again',
};

interface OnePhotoProps {
  itemId: string;
  photo: Photo;
  slab: Item['slab'];
  isLocked: boolean;
  isDeleting: boolean;
  onDelete: () => unknown;
  onWay: (way: Way) => unknown;
}

/** What there is to say about a photo of an own card, and what somebody can do about it. */
export function OnePhoto({
  itemId,
  photo,
  slab,
  isLocked,
  isDeleting,
  onDelete,
  onWay,
}: OnePhotoProps) {
  const state = photo.status === 'ready' ? photo.checks?.cornerState : undefined;
  const notes = notesOf(photo, slab);
  const ways = new Set([...notes.flatMap((note) => note.ways), ...waysOf(photo)]);
  const name = SIDE_NAMES[photo.kind];
  return (
    <div className="stack tight" role="group" aria-label={name}>
      <div className="line">
        <h3>{name}</h3>
        {!isLocked && (
          <Button icon="trash" needsConnection isBusy={isDeleting} onTap={onDelete}>
            Delete
          </Button>
        )}
      </div>
      {notes.map(({ kind, text }) => (
        <Note key={text} kind={kind} text={text} />
      ))}
      {!isLocked && ways.size > 0 && (
        <div className="row-of-ways">
          {[...ways].map((way) => (
            <Button
              key={way}
              needsConnection={way === 'corners' || way === 'confirm'}
              onTap={() => onWay(way)}
            >
              {WAYS[way]}
            </Button>
          ))}
        </div>
      )}
      {(state === 'set' || state === 'found') && (
        <WhitePicture itemId={itemId} photoId={photo.id} />
      )}
    </div>
  );
}

/** The worker needs a second or two. After a minute something is wrong, and asking does not help. */
const ASK_EVERY_MS = 2_000;
const ASK_FOR_MS = 60_000;

/** The studio picture on white, to upload it to another store. What buyers see here stays as it is. */
function WhitePicture({ itemId, photoId }: { itemId: string; photoId: string }) {
  const white = useSend('POST /v1/items/{itemId}/photos/{photoId}/white');
  const isHere = useIsHere();
  const [step, setStep] = useState<'making' | 'late' | { url: string }>();
  async function make(): Promise<void> {
    setStep('making');
    const until = Date.now() + ASK_FOR_MS;
    while (isHere.current && Date.now() < until) {
      const { answer } = await white.send({ path: { itemId, photoId } });
      if (answer?.state !== 'making') return setStep(answer);
      await new Promise((resolve) => setTimeout(resolve, ASK_EVERY_MS));
    }
    setStep('late');
  }
  return (
    <>
      <div className="row-of-ways">
        <Button needsConnection isBusy={step === 'making'} onTap={make}>
          White picture for other stores
        </Button>
      </div>
      {step === 'making' && <p role="status">One moment.</p>}
      {step === 'late' && <Note kind="info" text="It is not ready yet. Try again soon." />}
      {typeof step === 'object' && (
        <div>
          <a className="out" href={step.url} target="_blank" rel="noopener noreferrer">
            Open the white picture
          </a>
          <p className="hint" role="status">
            Hold the picture to save it. The link works for an hour.
          </p>
        </div>
      )}
      <Refused by={white} />
    </>
  );
}
