'use client';
import { useEffect, useEffectEvent, useState } from 'react';

import type { ApiError } from '../../api/call.ts';
import { refusalText } from '../../api/refusals.ts';
import { useSend } from '../../api/use-send.ts';
import { useIsHere } from '../../here.ts';
import type { Item } from '../../offline/copy.ts';
import type { PhotoEntry } from '../../offline/entries.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { ask, choose } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Photos } from '../../parts/Photos.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { run } from '../../run.ts';
import { cardName } from '../../text/card-name.ts';
import './capture.css';
import { usePhotoParts, useStockParts } from './later-parts.ts';
import { OnePhoto } from './OnePhoto.tsx';
import { missingSides, type Photo, type Side, SIDE_NAMES, toShow, type Way } from './photo-text.ts';
import type { Photographed } from './PhotoSheet.tsx';
import { TakePhotos } from './TakePhotos.tsx';

/** For a button that leads here. */
export const PHOTOS = 'photos';

const REFRESH = { refresh: ['GET /v1/items/{itemId}'] } as const;

interface ItemPhotosProps {
  item: Item;
  /** Undefined until the API has answered, because their links come from there. */
  photos: Photo[] | undefined;
  /** Why it does not answer. */
  error: ApiError | null;
  /** On hold or sold: its photos stay as they are. */
  isLocked: boolean;
  onReload: () => void;
  /** To the field with the number of the slab. */
  onNumber: () => void;
}

/** The photos of an own card, what is wrong with them, and what somebody can do about it. */
export function ItemPhotos({
  item,
  photos: known,
  error,
  isLocked,
  onReload,
  onNumber,
}: ItemPhotosProps) {
  const { id, sellerId, slab, sealedProduct } = item;
  const name = cardName(item);
  const waiting = useWaiting();
  const isHere = useIsHere();
  const parts = usePhotoParts();
  const stockParts = useStockParts();
  const confirm = useSend('POST /v1/items/{itemId}/photos/{photoId}/confirm', REFRESH);
  const remove = useSend('DELETE /v1/items/{itemId}/photos/{photoId}', REFRESH);
  const removeRefused = useSend('DELETE /v1/items/{itemId}/photos/{photoId}', REFRESH);
  const [taking, setTaking] = useState<{ sides: readonly Side[]; instead?: Photo }>();
  /** The id of the photo whose corners somebody sets. */
  const [cornersOf, setCornersOf] = useState<string>();
  const own = waiting.filter(
    (entry): entry is PhotoEntry =>
      entry.kind === 'photo' && 'itemId' in entry.item && entry.item.itemId === id,
  );
  const unsent = own.filter(({ state }) => state === 'waiting');
  const stuck = own.filter(({ state }) => state === 'stuck');
  const sent = own.length - unsent.length - stuck.length;
  const lookAgain = useEffectEvent(onReload);
  useEffect(() => {
    if (sent > 0) lookAgain(); // another one has arrived
  }, [sent]);

  const photos = toShow(
    known ?? [],
    [...unsent, ...stuck].map(({ side }) => side),
  );
  const missing = missingSides([
    ...unsent.map(({ side }) => side),
    ...item.photos
      .filter(({ status }) => status === 'ready' || status === 'processing')
      .map(({ kind }) => kind),
  ]);
  const crooked = photos.find((photo) => photo.id === cornersOf);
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
    if (way === 'corners') setCornersOf(photo.id);
    if (way === 'again') {
      setTaking({ sides: [photo.kind], ...(photo.status === 'rejected' && { instead: photo }) });
    }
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
    if (!isSure) return;
    const { error } = await remove.send({ path: { itemId: id, photoId } });
    if (error === undefined || error.code === 'not_found' || isHere.current) return;
    // They are on another page by now, and believe that others do not see it any more.
    await choose({
      title: 'The photo was not deleted',
      text: `${name.line1}: ${refusalText(remove.route, error).text}`,
      options: [{ value: 'ok', label: 'All right' }],
    });
  }

  return (
    <section id={PHOTOS} className="panel stack" aria-label="Photos">
      <h2 className="legend">Photos</h2>
      {shown.length > 0 && <Photos photos={shown} name={name.spoken} onBroken={onReload} />}
      {photos.map((photo) => (
        <OnePhoto
          key={photo.id}
          itemId={id}
          photo={photo}
          slab={slab}
          isLocked={isLocked}
          isDeleting={remove.isSending}
          onDelete={() => drop(photo)}
          onWay={(way) => go(way, photo)}
        />
      ))}
      <Refused by={confirm} />
      {remove.error?.code !== 'not_found' && <Refused by={remove} />}
      {stuck.map((entry) => (
        <div
          key={entry.id}
          className="stack tight"
          role="group"
          aria-label={SIDE_NAMES[entry.side]}
        >
          <h3>{SIDE_NAMES[entry.side]}</h3>
          {stockParts && <stockParts.Trouble entry={entry} />}
        </div>
      ))}
      {known && photos.length + unsent.length + stuck.length === 0 && <p>No photo yet.</p>}
      {known === undefined && error?.code === 'offline' && (
        <p>You see them when there is a connection.</p>
      )}
      {unsent.length > 0 && (
        <p role="status">
          {unsent.length} {unsent.length === 1 ? 'photo waits' : 'photos wait'} on this phone to be
          sent.
        </p>
      )}
      {!isLocked && (
        <div className="two">
          {missing.length > 0 && (
            <Button kind="second" icon="camera" onTap={() => setTaking({ sides: missing })}>
              {missing.length === 2 ? 'Front and back' : `Add the ${missing[0]}`}
            </Button>
          )}
          <Button icon="plus" onTap={() => setTaking({ sides: ['other'] })}>
            One more
          </Button>
        </div>
      )}
      {taking && (
        <TakePhotos
          of={of}
          sides={taking.sides}
          onKept={() => {
            if (taking.instead === undefined) return;
            // Nobody waits for that, and the server forgets it by itself after some days.
            const path = { itemId: id, photoId: taking.instead.id };
            run(() => removeRefused.send({ path }));
          }}
          onClose={() => setTaking(undefined)}
        />
      )}
      <Sheet
        title={crooked ? `Corners: ${SIDE_NAMES[crooked.kind]}` : ''}
        isOpen={crooked !== undefined}
        onClose={() => setCornersOf(undefined)}
      >
        {crooked && parts && (
          <parts.SetCorners
            itemId={id}
            photo={crooked}
            shape={slab ? 'slab' : 'card'}
            onReload={onReload}
            onDone={() => setCornersOf(undefined)}
          />
        )}
      </Sheet>
    </section>
  );
}
