import type { Corners, Point } from '@app/domain';
import { areUsable } from '@app/slab';
import { expect, it } from 'vitest';

import { matrixFor, moveCorner, PREVIEW, startCorners, turn } from '../src/capture/corners.ts';
import { areaOf } from '../src/capture/view.ts';

const PHOTO = { width: 1_800, height: 2_400 };
const FLAT: Corners = [
  [400, 500],
  [1_300, 500],
  [1_300, 1_985],
  [400, 1_985],
];

/** Where the browser puts a point of the photo, by the rules of matrix3d(). */
function project(matrix: string, [x, y]: Point): Point {
  const m = matrix.slice('matrix3d('.length, -1).split(',').map(Number);
  const at = (row: number) => (m[row] ?? 0) * x + (m[4 + row] ?? 0) * y + (m[12 + row] ?? 0);
  return [at(0) / at(3), at(1) / at(3)];
}

it('lays each corner of the photo on a corner of the preview, for 200 different slabs', () => {
  let seed = 7;
  const near = (value: number) => {
    seed = (seed * 48_271) % 2_147_483_647;
    return value + (seed / 2_147_483_647 - 0.5) * 300;
  };
  const { width, height } = PREVIEW;
  const targets = [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height],
  ] as const;
  for (let count = 0; count < 200; count += 1) {
    const corners = FLAT.map(([x, y]) => [near(x), near(y)] as const);
    const matrix = matrixFor(corners as unknown as Corners, PREVIEW);
    for (const [index, corner] of corners.entries()) {
      const [x, y] = project(matrix, corner);
      const [wantedX, wantedY] = targets[index] ?? [];
      expect(x).toBeCloseTo(wantedX ?? NaN, 5);
      expect(y).toBeCloseTo(wantedY ?? NaN, 5);
    }
  }
});

it('turning twice gives the start again', () => {
  const turned = turn(FLAT, PHOTO);
  expect(turned[0]).toEqual(FLAT[2]); // upside down
  expect(turn(turned, PHOTO)).toEqual(FLAT);
});

it('a slab that lies on its side is turned by a quarter', () => {
  const photo = { width: 2_400, height: 1_800 };
  const lying: Corners = [
    [400, 400],
    [1_885, 400],
    [1_885, 1_300],
    [400, 1_300],
  ];
  expect(areUsable(lying, photo)).toBe(false);
  const turned = turn(lying, photo);
  expect(areUsable(turned, photo)).toBe(true);
  expect(areUsable(turn(turned, photo), photo)).toBe(true); // now with its other end up
  expect(turn(turned, photo)[0]).toEqual(turned[2]);
  expect(areUsable(startCorners(lying, photo), photo)).toBe(true);
});

it.each([PHOTO, { width: 2_400, height: 1_800 }, { width: 600, height: 2_400 }])(
  'begins with a frame that can be sent as it is, in a photo of %o',
  (photo) => {
    expect(areUsable(startCorners(undefined, photo), photo)).toBe(true);
  },
);

it('corners outside of the photo come back to its edge', () => {
  const cut: Corners = [[-40, 500], FLAT[1], FLAT[2], [-40, 1_985]];
  expect(startCorners(cut, PHOTO)[0]).toEqual([0, 500]);
  expect(moveCorner(FLAT, 1, [9_999, -5], PHOTO)).toEqual([
    FLAT[0],
    [PHOTO.width, 0],
    FLAT[2],
    FLAT[3],
  ]);
});

it('knows which part of the picture stands on the screen', () => {
  const picture = { width: 1_080, height: 1_920 };
  // As wide as the picture, and cut off above and below.
  expect(areaOf({ width: 540, height: 400 }, picture)).toEqual({
    x: 0,
    y: 560,
    width: 1_080,
    height: 800,
  });
  // The camera of a computer is wide, so the sides are cut off.
  const wide = areaOf({ width: 400, height: 400 }, { width: 1_600, height: 800 });
  expect(wide).toEqual({ x: 400, y: 0, width: 800, height: 800 });
  // A frame with a rim around it that goes beyond the screen.
  const part = { x: -20, y: 100, width: 440, height: 200 };
  expect(areaOf({ width: 400, height: 400 }, { width: 1_600, height: 800 }, part)).toEqual({
    x: 400,
    y: 200,
    width: 800,
    height: 400,
  });
});
