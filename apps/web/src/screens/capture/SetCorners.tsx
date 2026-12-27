'use client';
import type { Corners } from '@app/domain';
import { useState } from 'react';

import { useSend } from '../../api/use-send.ts';
import { type Size, startCorners, toSend } from '../../capture/corners.ts';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import './capture.css';
import { CornerEditor } from './CornerEditor.tsx';
import type { Photo } from './photo-text.ts';

/** As long as the worker makes a picture, and how often that is worth a try. */
const BUSY = { waitMs: 3_000, times: 5 };

/** The corners of a photo that the API has already. */
export function SetCorners({
  itemId,
  photo,
  onDone,
}: {
  itemId: string;
  photo: Photo;
  onDone: () => void;
}) {
  const change = useSend('PATCH /v1/items/{itemId}/photos/{photoId}', {
    refresh: ['GET /v1/items/{itemId}'],
  });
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
