import type { Size } from './corners.ts';
import type { Area } from './shrink.ts';

/**
 * Which part of the camera's picture stands on the screen. It fills its place and is cut off at two sides
 * (object-fit: cover). `part`: of that place, in pixels of the screen.
 */
export function areaOf(
  view: Size,
  picture: Size,
  part: Area = { x: 0, y: 0, width: view.width, height: view.height },
): Area {
  const scale = Math.max(view.width / picture.width, view.height / picture.height);
  const [left, top] = [
    (picture.width - view.width / scale) / 2,
    (picture.height - view.height / scale) / 2,
  ];
  const x = Math.max(0, part.x);
  const y = Math.max(0, part.y);
  return {
    x: left + x / scale,
    y: top + y / scale,
    width: (Math.min(view.width, part.x + part.width) - x) / scale,
    height: (Math.min(view.height, part.y + part.height) - y) / scale,
  };
}
