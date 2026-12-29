'use client';
import type { Corners } from '@app/domain';
import type { Shape } from '@app/slab';
import { useRef, useState } from 'react';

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
  shape,
  onReload,
  onDone,
}: {
  itemId: string;
  photo: Photo;
  shape: Shape;
  /** Asks the API for the photo again, because its link is good for an hour only. */
  onReload: () => void;
  onDone: () => void;
}) {
  const change = useSend('PATCH /v1/items/{itemId}/photos/{photoId}', {
    refresh: ['GET /v1/items/{itemId}'],
  });
  /** With the link that it had: with a newer one it would load again under the finger. */
  const [opened, setOpened] = useState<{ url: string; size: Size }>();
  const [isWaiting, setWaiting] = useState(false);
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
  if (opened === undefined) {
    return (
      <Original
        url={photo.links?.original}
        onOpen={(url, size) => setOpened({ url, size })}
        onReload={onReload}
      />
    );
  }
  const found = photo.corners ?? photo.checks?.foundCorners ?? undefined;
  return (
    <>
      <CornerEditor
        photo={opened.url}
        size={opened.size}
        first={startCorners(found, opened.size, shape)}
        shape={shape}
        isBusy={isWaiting}
        onFits={save}
      />
      {!isWaiting && <Refused by={change} />}
    </>
  );
}

/** The photo while it loads, and a way on when it does not come. */
function Original({
  url,
  onOpen,
  onReload,
}: {
  url: string | null | undefined;
  onOpen: (url: string, size: Size) => void;
  onReload: () => void;
}) {
  const [broken, setBroken] = useState<string>();
  const hasAsked = useRef(false);
  if (!url || url === broken) {
    return (
      <Note
        kind="bad"
        text="This photo is not here at the moment."
        action={{
          label: 'Try again',
          onTap: () => {
            setBroken(undefined);
            onReload();
          },
        }}
      />
    );
  }
  return (
    <img
      className="look"
      src={url}
      alt="As you took it"
      onLoad={({ currentTarget: { naturalWidth: width, naturalHeight: height } }) =>
        onOpen(url, { width, height })
      }
      onError={() => {
        setBroken(url);
        // The page can have been open for longer than its links are good.
        if (!hasAsked.current) onReload();
        hasAsked.current = true;
      }}
    />
  );
}
