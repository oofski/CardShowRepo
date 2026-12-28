'use client';
import type { Item } from '../../offline/copy.ts';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import './capture.css';
import { notesOf, type Photo, SIDE_NAMES, type Way, waysOf } from './photo-text.ts';

const WAYS: Record<Way, string> = {
  corners: 'Set the corners',
  confirm: 'Yes, I compared it',
  number: 'Correct the number',
  again: 'Take it again',
};

interface OnePhotoProps {
  photo: Photo;
  slab: Item['slab'];
  isLocked: boolean;
  isDeleting: boolean;
  onDelete: () => unknown;
  onWay: (way: Way) => unknown;
}

/** What there is to say about a photo of an own card, and what somebody can do about it. */
export function OnePhoto({ photo, slab, isLocked, isDeleting, onDelete, onWay }: OnePhotoProps) {
  const notes = notesOf(photo, slab);
  const ways = new Set([...notes.flatMap((note) => note.ways), ...waysOf(photo, slab)]);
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
    </div>
  );
}
