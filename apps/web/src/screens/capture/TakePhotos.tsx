'use client';
import { useEffect, useEffectEvent, useState } from 'react';

import { useCamera } from '../../capture/camera.ts';
import { createReader } from '../../capture/reader.ts';
import type { PhotoEntry } from '../../offline/entries.ts';
import { usePhotoParts } from './later-parts.ts';
import type { Photographed } from './PhotoSheet.tsx';

interface TakePhotosProps {
  of: Photographed;
  sides: readonly PhotoEntry['side'][];
  onClose: () => void;
}

/** Photos of a card on a page that has no camera of its own. Show it after a tap: it opens the camera at once. */
export function TakePhotos(props: TakePhotosProps) {
  const camera = useCamera();
  const [reader] = useState(createReader);
  const start = useEffectEvent(camera.open);
  useEffect(() => {
    start();
    return () => reader.end();
  }, [reader]);
  const parts = usePhotoParts();
  return parts && <parts.PhotoSheet {...props} camera={camera} reader={reader} />;
}
