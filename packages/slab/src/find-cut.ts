/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Cut } from '@app/domain';

import type { Raster } from './geometry.ts';
import { placeOnStage, type Shape, type Size, STAGE } from './shape.ts';
import { cutOf, INSET } from './stage.ts';

// Where the card is on a picture that was made before anybody wrote it down (D82). The corners in the tables say which sizes
// it can have, and the picture has to agree: around it there is only the ground of the stage, with a shadow that gets
// lighter with every pixel. No card has that inside of itself. When the two do not agree nobody knows it for sure.

type Colour = [number, number, number];
/** The largest difference of one of the three colours. */
const apart = (a: Colour, b: Colour) =>
  Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
const light = ([r, g, b]: Colour) => (r + g + b) / 3;

/** Outside of a side, in pixels: only ground there. The shadow falls down and to the right, so it is widest there. */
const RING = [3, 6, 10, 16, 24] as const;
/** The ground is grey and changes slowly, also after the compression: here it was 12 and 8 at most. */
const GROUND = { grey: 16, smooth: 10, share: 0.97 };
/** So much lighter the ground is at the last of these places than at the first one. Here it was 28 to 48. */
const SHADOW = 20;
/** The card begins where the ground ends. A border can have the colour of the shadow beside it, but not on all sides. */
const STEP = { least: 9, share: 0.3, sides: 2 };

/**
 * @param picture the large one, as people see it
 * @param sizes what cardSizes() gives for its corners, or the one of a slab
 */
export function findCut(picture: Raster, sizes: readonly Size[], shape: Shape): Cut | null {
  if (picture.width !== STAGE.width || picture.height !== STAGE.height) return null;
  const size = sizes.find((one) => isAround(picture, one));
  if (size === undefined) return null;
  return cutOf({ ...size, radius: findRadius(picture, size, shape) + INSET }, shape);
}

/** The four sides of what one sees of a plate, which is less than the plate itself. */
function sidesOf(plate: Size) {
  const { left, top } = placeOnStage(plate);
  return {
    left: left + INSET,
    top: top + INSET,
    right: left + plate.width - INSET,
    bottom: top + plate.height - INSET,
  };
}

const colourAt = ({ data, width }: Raster, x: number, y: number): Colour => {
  const i = (Math.floor(y) * width + Math.floor(x)) * 3;
  return [data[i]!, data[i + 1]!, data[i + 2]!];
};

/** Whether around a plate of this size there is nothing but ground, and the card right behind its sides. */
function isAround(picture: Raster, plate: Size): boolean {
  const { left, top, right, bottom } = sidesOf(plate);
  const [x, y] = [STAGE.width / 2, STAGE.height / 2];
  // Without the corners, which can be round.
  const [across, down] = [x - left - 110, y - top - 110];
  /** A place beside a side: along it from -1 to 1, and so many pixels outside of it. 0 is the first one of the card. */
  const sides = [
    { isShady: false, at: (along: number, out: number) => [x + along * across, top - out] },
    { isShady: false, at: (along: number, out: number) => [left - out, y + along * down] },
    { isShady: true, at: (along: number, out: number) => [x + along * across, bottom - 1 + out] },
    { isShady: true, at: (along: number, out: number) => [right - 1 + out, y + along * down] },
  ] as const;
  const places = Array.from({ length: 121 }, (_, i) => i / 60 - 1);
  let edges = 0;
  for (const { at, isShady } of sides) {
    /** The mean of five pixels along the side, because the compression leaves some grain. */
    const see = (along: number, out: number): Colour => {
      const sum: Colour = [0, 0, 0];
      for (let k = -2; k <= 2; k += 1) {
        const [u, v] = at(along + k / 600, out) as [number, number];
        colourAt(picture, u, v).forEach((value, c) => (sum[c]! += value / 5));
      }
      return sum;
    };
    const rings = places.map((along) => RING.map((out) => see(along, out)));
    const isGround = (ring: Colour[], i: number) =>
      ring.every((colour, k) => {
        const grey = Math.max(...colour) - Math.min(...colour);
        const beside = rings[Math.min(i + 1, rings.length - 1)]![k]!;
        return grey <= GROUND.grey && apart(colour, beside) <= GROUND.smooth;
      });
    if (rings.filter(isGround).length < GROUND.share * places.length) return false;
    const mean = (k: number) => rings.reduce((sum, ring) => sum + light(ring[k]!), 0);
    const rises = (mean(RING.length - 1) - mean(0)) / places.length;
    if (isShady && rises < SHADOW) return false;
    const steps = places.filter((along) => apart(see(along, 0), see(along, 1)) >= STEP.least);
    if (steps.length >= STEP.share * places.length) edges += 1;
  }
  return edges >= STEP.sides;
}

/**
 * What the corners can be: those of a slab, or of a card of a game. Any other card has sharp ones, which the stage makes 5.
 * When the arc of a slab cannot be seen, the ground there looks like the slab, and then rather a little of it stays.
 */
const RADII = {
  slab: { from: 18, to: 98, unknown: 36, least: 0.6 },
  card: { from: 38, to: 62, unknown: 5, least: 0.85 },
} satisfies Record<Shape, object>;

/** The stage has cut the corners round, so there is one arc with ground outside and card inside, in all four of them. */
function findRadius(picture: Raster, plate: Size, shape: Shape): number {
  const { left, top, right, bottom } = sidesOf(plate);
  const { from, to, unknown, least } = RADII[shape];
  let best = { radius: unknown, jump: 0 };
  for (let radius = 5; radius <= to; radius += 1) {
    let [sum, hits, count] = [0, 0, 0];
    for (const [sx, sy] of [
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
    ] as const) {
      const [x, y] = [
        sx > 0 ? right - radius : left + radius,
        sy > 0 ? bottom - radius : top + radius,
      ];
      for (let angle = 20; angle <= 70; angle += 2.5) {
        const dx = sx * Math.cos((angle * Math.PI) / 180);
        const dy = sy * Math.sin((angle * Math.PI) / 180);
        const at = (r: number) => colourAt(picture, x + dx * r, y + dy * r);
        const jump = apart(at(radius - 1), at(radius + 1));
        sum += Math.min(jump, 60); // or one bright spot would decide
        if (jump >= STEP.least) hits += 1;
        count += 1;
      }
    }
    if (sum / count > best.jump && hits >= least * count) best = { radius, jump: sum / count };
  }
  return best.radius < from ? unknown : best.radius;
}
