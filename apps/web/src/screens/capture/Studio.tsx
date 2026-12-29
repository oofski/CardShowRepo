'use client';
import type { Corners } from '@app/domain';
import { placeOnStage, plateSize, type Shape, STAGE } from '@app/slab';
import { useEffect, useRef, useState } from 'react';

import { matrixFor } from '../../capture/corners.ts';
import type { Reader } from '../../capture/reader.ts';
import type { Shrunk } from '../../capture/shrink.ts';
import type { CoveredPlace } from '../../capture/worker.ts';
import './capture.css';

interface StudioProps {
  photo: Shrunk;
  /** The address of the photo. */
  url: string;
  corners: Corners;
  shape: Shape;
  reader: Reader;
  /** Of the whole picture on the page. */
  width?: number;
  /** Where a light covers the card, as soon as somebody has looked. */
  onCovered?: (covered: CoveredPlace[]) => void;
}

/** More pixels than this for each one of the page nobody sees, and a slow phone needs its time for them. */
const SHARPEST = 2;

/**
 * How others will see it. The worker of the page makes the picture with the same code as the server. Until it is there,
 * or when the worker does not start, the photo itself is shown, cut out and straight.
 */
export function Studio({
  photo,
  url,
  corners,
  shape,
  reader,
  width = 230,
  onCovered,
}: StudioProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  /** The corners of which the picture is there. */
  const [finished, setFinished] = useState<{ corners: Corners; url: string }>();
  const tell = useRef(onCovered);
  useEffect(() => {
    tell.current = onCovered;
  });
  useEffect(() => {
    let isOver = false;
    const make = async () => {
      const picture = await createImageBitmap(photo.file);
      const pixels = Math.round(width * Math.min(SHARPEST, devicePixelRatio));
      const input = { picture, corners, shape, width: pixels };
      const made = await reader.ask('finish', input);
      const { current } = canvas;
      if (isOver || current === null) {
        made.picture.close();
        return;
      }
      [current.width, current.height] = [made.picture.width, made.picture.height];
      current.getContext('bitmaprenderer')?.transferFromImageBitmap(made.picture);
      setFinished({ corners, url });
      tell.current?.(made.covered);
    };
    make().catch(() => {}); // what is below the picture stays
    return () => {
      isOver = true;
    };
  }, [photo, url, corners, shape, reader, width]);

  const scale = width / STAGE.width;
  const px = (value: number) => `${value * scale}px`;
  const plate = plateSize(corners, photo, shape);
  const { left, top } = placeOnStage(plate);
  const straight = { width: plate.width * scale, height: plate.height * scale };
  const isFinished = finished?.corners === corners && finished.url === url;
  return (
    <div
      className="studio"
      role="img"
      aria-label="The finished picture, as others will see it"
      data-finished={isFinished}
      style={{ width, height: px(STAGE.height) }}
    >
      <div
        className={`studio-plate ${shape}`}
        style={{ left: px(left), top: px(top), ...straight }}
      >
        <img
          src={url}
          alt=""
          draggable={false}
          width={photo.width}
          height={photo.height}
          style={{ transform: matrixFor(corners, straight) }}
        />
      </div>
      <canvas ref={canvas} hidden={!isFinished} />
    </div>
  );
}
