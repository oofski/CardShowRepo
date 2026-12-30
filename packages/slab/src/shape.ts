import type { Corners } from '@app/domain';

import { trueShape } from './geometry.ts';

/** A graded slab, or a card without a case: upright, on its side, old and narrow, or in a sleeve or a toploader. */
export type Shape = 'slab' | 'card';

export interface Size {
  width: number;
  height: number;
}

/** Every studio picture has this size, so that all of them look alike next to each other. */
export const STAGE: Size = { width: 1440, height: 2200 };
export const SLAB: Size = { width: 1200, height: 1980 };
/** 63.5 x 88.9 mm. */
const CARD = 1.4;
interface Most {
  upright: Size;
  onItsSide: Size;
}
/** So large is a card on the stage at most. */
const MOST: Most = {
  upright: { width: 1200, height: 1900 },
  onItsSide: { width: 1300, height: 1200 },
};
/** The same until D56. Pictures from then are still there. */
const MOST_BEFORE: Most = {
  upright: { width: 1120, height: 1840 },
  onItsSide: { width: 1260, height: 1100 },
};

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

/** How far a shape is from a card of today, upright or on its side. 0.05 = five hundredths too long or too short. */
export const farFromCard = (aspect: number): number =>
  Math.abs(Math.abs(Math.log(aspect)) - Math.log(CARD));
/** Lenses of phones as a share of the long side of the photo, and how often each of them is used for a card. */
const LENSES = [
  [0.75, 1],
  [0.95, 1],
  [1.2, 0.6],
  [1.5, 0.3],
] as const;

/** Height divided by width as all usual lenses see it together, and how far they are apart. */
export function cardShape(
  corners: Corners,
  photo: Size,
): { aspect: number; skew: number; unsure: number } {
  const long = Math.max(photo.width, photo.height);
  const all = LENSES.map(([lens, often]) => {
    const shape = trueShape(corners, photo, lens * long);
    return { ...shape, share: often * Math.exp(-((shape.skew / 0.012) ** 2) / 2) + 1e-9 };
  });
  const sum = all.reduce((total, { share }) => total + share, 0);
  const mean = all.reduce((total, one) => total + Math.log(one.aspect) * one.share, 0) / sum;
  const spread = all.reduce((t, one) => t + (Math.log(one.aspect) - mean) ** 2 * one.share, 0);
  return {
    aspect: Math.exp(mean),
    skew: Math.min(...all.map(({ skew }) => Math.abs(skew))),
    unsure: Math.sqrt(spread / sum),
  };
}

const USUAL = [CARD, 1 / CARD, SLAB.height / SLAB.width];
/** How far an aspect is from a usual one. 0.05 = five hundredths too long or too short. */
const farFrom = (usual: number, aspect: number) => Math.abs(Math.log(aspect / usual));
const farFromUsual = (aspect: number) => Math.min(...USUAL.map((one) => farFrom(one, aspect)));

/**
 * Every shape that the corners can have. When a phone is only tilted forwards or back, each focal length gives right
 * angles, and a few pixels would decide by chance between a card and one that is a fifth longer.
 */
function possibleShapes(corners: Corners, photo: Size): number[] {
  const long = Math.max(photo.width, photo.height);
  const all = [0.75, 1.05, 1.5].map((f) => trueShape(corners, photo, f * long));
  const least = Math.min(...all.map(({ skew }) => Math.abs(skew)));
  return all.filter(({ skew }) => Math.abs(skew) < least + 0.015).map(({ aspect }) => aspect);
}

/** Whoever sets the corners of a graded item can have put them on the card alone. */
export const shapeOf = (corners: Corners, photo: Size): Shape =>
  possibleShapes(corners, photo).some((aspect) => aspect > 1.52 && aspect < 1.8) ? 'slab' : 'card';

/** The size of the straight picture for these corners. A slab always has the same, a card its own shape. */
export const plateSize = (corners: Corners, photo: Size, shape: Shape): Size =>
  shape === 'slab' ? SLAB : cardSize(corners, photo, MOST);

/** Every size that the picture of a card from these corners can have, whenever it was made. */
export const cardSizes = (corners: Corners, photo: Size): Size[] =>
  [MOST, MOST_BEFORE].map((most) => cardSize(corners, photo, most));

function cardSize(corners: Corners, photo: Size, { upright, onItsSide }: Most): Size {
  const aspect = possibleShapes(corners, photo).reduce((a, b) =>
    farFromUsual(b) < farFromUsual(a) ? b : a,
  );
  // Nobody measures so well by eye, so what is nearly a usual card is one.
  const tall = [CARD, 1 / CARD].find((usual) => farFrom(usual, aspect) < 0.05) ?? aspect;
  const most = tall > 1 ? upright : onItsSide;
  const width = Math.min(most.width, most.height / tall);
  return { width: Math.round(width), height: Math.round(width * tall) };
}

/** In the middle of the stage. */
export const placeOnStage = ({ width, height }: Size): { left: number; top: number } => ({
  left: Math.round((STAGE.width - width) / 2),
  top: Math.round((STAGE.height - height) / 2),
});

type Corner = 0 | 1 | 2 | 3;
/**
 * Checks corners that come from outside: in order, inside the photo, and roughly the shape of a slab or a card. It stands
 * here and not beside findSlab(), because the page needs it too, and would load all of the finder with it.
 */
export function areUsable(quad: Corners, photo: Size, shape: Shape = 'slab'): boolean {
  const slack = 2; // what lies outside the photo would have to be invented
  const inPhoto = quad.every(
    ([x, y]) => x >= -slack && y >= -slack && x <= photo.width + slack && y <= photo.height + slack,
  ); // false for NaN too
  // Clockwise and without a dent: every corner turns the same way.
  const turns = quad.every((p, i) => {
    const [q, r] = [quad[((i + 1) % 4) as Corner], quad[((i + 2) % 4) as Corner]];
    return (
      (q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]) >
      0.01 * photo.width * photo.height
    );
  });
  if (!inPhoto || !turns) return false;
  const side = (i: Corner, j: Corner) =>
    Math.hypot(quad[i][0] - quad[j][0], quad[i][1] - quad[j][1]);
  const ratio = (side(0, 3) + side(1, 2)) / (side(0, 1) + side(3, 2));
  // Seen at an angle, so wider than the range of real ones.
  return shape === 'slab' ? ratio > 1.3 && ratio < 2 : ratio > 0.45 && ratio < 2.3;
}
