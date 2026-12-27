'use client';
import { useEffect, useEffectEvent, useState } from 'react';

import { useSend } from '../../api/use-send.ts';
import type { Item } from '../../offline/copy.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { Photos } from '../../parts/Photos.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { cardName } from '../../text/card-name.ts';
import './capture.css';
import { usePhotoParts } from './later-parts.ts';
import { notesOf, type Photo, SIDE_NAMES, type Way } from './photo-text.ts';
import type { Photographed } from './PhotoSheet.tsx';
import { TakePhotos } from './TakePhotos.tsx';

type Side = Photo['kind'];

/** For a button that leads here. */
export const PHOTOS = 'photos';

const REFRESH = { refresh: ['GET /v1/items/{itemId}'] } as const;
const WAYS: Record<Way, string> = {
  corners: 'Set the corners',
  confirm: 'Yes, I compared it',
  number: 'Correct the number',
  again: 'Take it again',
};

interface ItemPhotosProps {
  item: Item;
  /** Undefined without a connection, because their links come from the API. */
  photos: Photo[] | undefined;
  /** On hold or sold: its photos stay as they are. */
  isLocked: boolean;
  onReload: () => void;
  /** To the field with the number of the slab. */
  onNumber: () => void;
}

/** The photos of an own card, what is wrong with them, and what somebody can do about it. */
export function ItemPhotos({ item, photos: known, isLocked, onReload, onNumber }: ItemPhotosProps) {
  const { id, sellerId, slab, sealedProduct } = item;
  const name = cardName(item);
  const waiting = useWaiting();
  const parts = usePhotoParts();
  const confirm = useSend('POST /v1/items/{itemId}/photos/{photoId}/confirm', REFRESH);
  const remove = useSend('DELETE /v1/items/{itemId}/photos/{photoId}', REFRESH);
  const [sides, setSides] = useState<readonly Side[]>();
  const [cornersOf, setCornersOf] = useState<Photo>();
  const own = waiting.filter(
    (entry) => entry.kind === 'photo' && 'itemId' in entry.item && entry.item.itemId === id,
  );
  const unsent = own.filter(({ state }) => state !== 'done').length;
  const sent = own.length - unsent;
  const lookAgain = useEffectEvent(onReload);
  useEffect(() => {
    if (sent > 0) lookAgain(); // another one has arrived
  }, [sent]);

  // The API has a place for each photo before its file is there. Only the queue knows about that.
  const photos = known?.filter(({ status }) => status !== 'waiting') ?? [];
  const shown = photos.flatMap(({ kind, links }) =>
    links === null ? [] : [{ kind, large: links.large }],
  );
  const of: Photographed = {
    item: { itemId: id },
    sellerId,
    title: name.line1,
    kind: slab ? 'slab' : sealedProduct ? 'box' : 'card',
    ...(slab && { slab }),
  };

  async function go(way: Way, photo: Photo): Promise<void> {
    if (way === 'corners') setCornersOf(photo);
    if (way === 'again') setSides([photo.kind]);
    if (way === 'number') onNumber();
    if (way === 'confirm' && slab?.certNumber) {
      const path = { itemId: id, photoId: photo.id };
      await confirm.send({ path, body: { certNumber: slab.certNumber } });
    }
  }
  async function drop({ id: photoId, kind }: Photo): Promise<void> {
    const isSure = await ask({
      title: `Delete this photo? (${SIDE_NAMES[kind]})`,
      yes: 'Delete it',
      no: 'Keep it',
      careful: true,
    });
    if (isSure) await remove.send({ path: { itemId: id, photoId } });
  }

  return (
    <section id={PHOTOS} className="panel stack" aria-label="Photos">
      <h2 className="legend">Photos</h2>
      {shown.length > 0 && <Photos photos={shown} name={name.spoken} onBroken={onReload} />}
      {photos.map((photo) => {
        const notes = notesOf(photo, slab);
        const ways = new Set(notes.flatMap((note) => note.ways));
        return (
          <div
            key={photo.id}
            className="stack tight"
            role="group"
            aria-label={SIDE_NAMES[photo.kind]}
          >
            <div className="line">
              <h3>{SIDE_NAMES[photo.kind]}</h3>
              {!isLocked && (
                <Button icon="trash" isBusy={remove.isSending} onTap={() => drop(photo)}>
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
                  <Button key={way} onTap={() => go(way, photo)}>
                    {WAYS[way]}
                  </Button>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <Refused by={confirm} />
      <Refused by={remove} />
      {photos.length === 0 && unsent === 0 && (
        <p>{known ? 'No photo yet.' : 'You see them when there is a connection.'}</p>
      )}
      {unsent > 0 && (
        <p role="status">
          {unsent} {unsent === 1 ? 'photo waits' : 'photos wait'} on this phone to be sent.
        </p>
      )}
      {!isLocked && (
        <div className="two">
          <Button kind="second" icon="camera" onTap={() => setSides(['front', 'back'])}>
            Front and back
          </Button>
          <Button icon="plus" onTap={() => setSides(['other'])}>
            One more
          </Button>
        </div>
      )}
      {sides && <TakePhotos of={of} sides={sides} onClose={() => setSides(undefined)} />}
      <Sheet
        title={cornersOf ? `Corners: ${SIDE_NAMES[cornersOf.kind]}` : ''}
        isOpen={cornersOf !== undefined}
        onClose={() => setCornersOf(undefined)}
      >
        {cornersOf && parts && (
          <parts.SetCorners itemId={id} photo={cornersOf} onDone={() => setCornersOf(undefined)} />
        )}
      </Sheet>
    </section>
  );
}
