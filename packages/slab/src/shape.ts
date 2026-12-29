import type { Corners } from '@app/domain';

import { trueShape } from './geometry.ts';

/** A graded slab, or a card without a case: upright, on its side, old and narrow, or in a sleeve or a toploader. */
export type Shape = 'slab' | 'card';

interface Size {
  width: number;
  height: number;
}

/** Every studio picture has this size, so that all of them look alike next to each other. */
export const STAGE: Size = { width: 1440, height: 2200 };
const SLAB: Size = { width: 1200, height: 1980 };
/** 63.5 x 88.9 mm. */
const CARD = 1.4;
/** So large is a card on the stage at most, upright and on its side. */
const UPRIGHT: Size = { width: 1120, height: 1840 };
const ON_ITS_SIDE: Size = { width: 1260, height: 1100 };

/** Height divided by width of the thing in the photo. The focal length is not known, so the best right angles win. */
export function likelyShape(
  corners: Corners,
  photo: Size,
  long: number,
): { aspect: number; skew: number } {
  return [0.75, 1.05, 1.5]
    .map((f) => trueShape(corners, photo, f * long))
    .reduce((a, b) => (Math.abs(b.skew) < Math.abs(a.skew) ? b : a));
}

/** Whoever sets the corners of a graded item can have put them on the card alone. */
export function shapeOf(corners: Corners, photo: Size): Shape {
  const { aspect } = likelyShape(corners, photo, Math.max(photo.width, photo.height));
  return aspect > 1.52 && aspect < 1.8 ? 'slab' : 'card';
}

/** The size of the straight picture for these corners. A slab always has the same, a card its own shape. */
export function plateSize(corners: Corners, photo: Size, shape: Shape): Size {
  if (shape === 'slab') return SLAB;
  const { aspect } = likelyShape(corners, photo, Math.max(photo.width, photo.height));
  // Nobody measures so well by eye, so what is nearly a usual card is one.
  const isUsual = (one: number) => Math.abs(aspect / one - 1) < 0.05;
  const tall = isUsual(CARD) ? CARD : isUsual(1 / CARD) ? 1 / CARD : aspect;
  const most = tall > 1 ? UPRIGHT : ON_ITS_SIDE;
  const width = Math.min(most.width, most.height / tall);
  return { width: Math.round(width), height: Math.round(width * tall) };
}

/** In the middle of the stage. */
export const placeOnStage = ({ width, height }: Size): { left: number; top: number } => ({
  left: Math.round((STAGE.width - width) / 2),
  top: Math.round((STAGE.height - height) / 2),
});
