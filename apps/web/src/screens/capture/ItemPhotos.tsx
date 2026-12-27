'use client';
import type { Corners } from '@app/domain';
import { useEffect, useEffectEvent, useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { useSend } from '../../api/use-send.ts';
import { type Size, startCorners, toSend } from '../../capture/corners.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { Photos } from '../../parts/Photos.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { cardName } from '../../text/card-name.ts';
import './capture.css';
import { CornerEditor } from './CornerEditor.tsx';
import { notesOf, type Photo, SIDE_NAMES, type Way } from './photo-text.ts';
import type { Photographed } from './PhotoSheet.tsx';
import { TakePhotos } from './TakePhotos.tsx';

type Item = Answer<'GET /v1/items/{itemId}'>;
type Side = Photo['kind'];

const REFRESH = { refresh: ['GET /v1/items/{itemId}'] } as const;
const WAYS: Record<Way, string> = {
  corners: 'Set the corners',
  confirm: 'Yes, I compared it',
  number: 'Correct the number',
  again: 'Take it again',
};

interface ItemPhotosProps {
  item: Item;
  /** On hold or sold: its photos stay as they are. */
  isLocked: boolean;
  onReload: () => void;
  /** To the field with the number of the slab. */
  onNumber: () => void;
}

/** The photos of an own card, what is wrong with them, and what somebody can do about it. */
export function ItemPhotos({ item, isLocked, onReload, onNumber }: ItemPhotosProps) {
  const { id, sellerId, slab, sealedProduct } = item;
  const name = cardName(item);
  const waiting = useWaiting();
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
  const photos = item.photos.filter(({ status }) => status !== 'waiting');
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
    <section className="panel stack" aria-label="Photos">
      <h2 className="legend">Photos</h2>
      {shown.length > 0 && <Photos photos={shown} name={name.spoken} onBroken={onReload} />}
      {photos.map((photo) => {
        const notes = notesOf(photo, slab);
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
            {notes.map(({ kind, text, ways }) => (
              <div key={text} className="stack tight">
                <Note kind={kind} text={text} />
                {!isLocked && ways.length > 0 && (
                  <div className="row-of-ways">
                    {ways.map((way) => (
                      <Button key={way} onTap={() => go(way, photo)}>
                        {WAYS[way]}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        );
      })}
      <Refused by={confirm} />
      <Refused by={remove} />
      {photos.length === 0 && unsent === 0 && <p>No photo yet. A card with one sells faster.</p>}
      {unsent > 0 && (
        <p role="status">
          {unsent} {unsent === 1 ? 'photo waits' : 'photos wait'} on this phone to be sent.
        </p>
      )}
      {!isLocked && (
        <div className="two">
          <Button kind="second" icon="camera" onTap={() => setSides(['front', 'back'])}>
            Take front and back
          </Button>
          <Button icon="plus" onTap={() => setSides(['other'])}>
            One more photo
          </Button>
        </div>
      )}
      {sides && <TakePhotos of={of} sides={sides} onClose={() => setSides(undefined)} />}
      <Sheet
        title={cornersOf ? `Corners: ${SIDE_NAMES[cornersOf.kind]}` : ''}
        isOpen={cornersOf !== undefined}
        onClose={() => setCornersOf(undefined)}
      >
        {cornersOf && (
          <SetCorners itemId={id} photo={cornersOf} onDone={() => setCornersOf(undefined)} />
        )}
      </Sheet>
    </section>
  );
}

const PHOTO_ROUTE = 'PATCH /v1/items/{itemId}/photos/{photoId}';
/** As long as the worker makes a picture, and how often that is worth a try. */
const BUSY = { waitMs: 3_000, times: 5 };

/** The corners of a photo that the API has already. */
function SetCorners({
  itemId,
  photo,
  onDone,
}: {
  itemId: string;
  photo: Photo;
  onDone: () => void;
}) {
  const change = useSend(PHOTO_ROUTE, REFRESH);
  const [size, setSize] = useState<Size>();
  const [isWaiting, setWaiting] = useState(false);
  const original = photo.links?.original;
  async function save(corners: Corners): Promise<void> {
    const path = { itemId, photoId: photo.id };
    setWaiting(true);
    for (let tries = 0; tries < BUSY.times; tries += 1) {
      const { answer, error } = await change.send({ path, body: { corners: toSend(corners) } });
      if (answer !== undefined) {
        onDone();
        return;
      }
      if (error.code !== 'photo_busy') break;
      await new Promise((resolve) => setTimeout(resolve, BUSY.waitMs));
    }
    setWaiting(false);
  }
  if (!original)
    return <Note kind="bad" text="This photo is not here at the moment. Take it again." />;
  if (size === undefined) {
    return (
      <img
        className="look"
        src={original}
        alt="As you took it"
        onLoad={({ currentTarget: { naturalWidth: width, naturalHeight: height } }) =>
          setSize({ width, height })
        }
      />
    );
  }
  const found = photo.corners ?? photo.checks?.foundCorners ?? undefined;
  return (
    <>
      <CornerEditor
        photo={original}
        size={size}
        first={startCorners(found, size)}
        isBusy={isWaiting}
        onFits={save}
      />
      {!isWaiting && <Refused by={change} />}
    </>
  );
}
