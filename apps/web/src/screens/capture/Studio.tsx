'use client';
import type { Corners } from '@app/domain';
import { placeOnStage, plateSize, type Shape, STAGE } from '@app/slab';

import { matrixFor, type Size } from '../../capture/corners.ts';
import './capture.css';

interface StudioProps {
  /** The address of the photo. */
  photo: string;
  size: Size;
  corners: Corners;
  shape: Shape;
  /** Of the whole picture on the page. */
  width?: number;
}

/** How buyers will see it. The server makes the picture itself, with the same place, edge and shadow. */
export function Studio({ photo, size, corners, shape, width = 230 }: StudioProps) {
  const scale = width / STAGE.width;
  const px = (value: number) => `${value * scale}px`;
  const plate = plateSize(corners, size, shape);
  const { left, top } = placeOnStage(plate);
  const straight = { width: plate.width * scale, height: plate.height * scale };
  return (
    <div
      className="studio"
      role="img"
      aria-label="The finished picture, as buyers will see it"
      style={{ width, height: px(STAGE.height) }}
    >
      <div
        className={`studio-plate ${shape}`}
        style={{ left: px(left), top: px(top), ...straight }}
      >
        <img
          src={photo}
          alt=""
          draggable={false}
          width={size.width}
          height={size.height}
          style={{ transform: matrixFor(corners, straight) }}
        />
      </div>
    </div>
  );
}
