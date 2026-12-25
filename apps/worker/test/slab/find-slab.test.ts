import type { Corners } from '@app/domain';
import { describe, expect, it } from 'vitest';

import { areUsable, findSlab } from '../../src/photos/slab/find-slab.ts';
import { cornersAt, photograph, type Shape, slab } from './draw.ts';

const AT = [345, 330] as const;

describe('finding the slab', () => {
  it('is sure about one slab on a table', async () => {
    const found = await findSlab(await photograph(slab(...AT)));
    expect(found).toMatchObject({ isSure: true, doubts: [] });
    for (const [index, [x, y]] of cornersAt(...AT).entries()) {
      const [foundX = 0, foundY = 0] = found?.corners[index] ?? [];
      expect(Math.hypot(foundX - x, foundY - y)).toBeLessThan(4);
    }
  });

  // In each of these the wrong lines can look like a slab. A picture of the wrong place is worse than none.
  it.each<[string, Shape[]]>([
    ['a stack of slabs', [...slab(385, 365), ...slab(...AT)]],
    [
      'a slab in a sleeve',
      [
        ...slab(...AT),
        { x: 290, y: 250, width: 920, height: 1475, colour: 0xffffff, opacity: 0.8, outline: 4 },
      ],
    ],
    [
      'a slab on a sheet of its shape',
      [{ x: 285, y: 235, width: 930, height: 1530, colour: 0xc94f3d }, ...slab(...AT)],
    ],
    [
      'a sealed box',
      [
        { x: 345, y: 330, width: 810, height: 1340, colour: 0xa03040 },
        { x: 420, y: 430, width: 660, height: 300, colour: 0xffffff },
      ],
    ],
    ['a slab that is cut off', slab(345, 800)],
    ['an empty table', []],
  ])('is not sure about %s', async (_, shapes) => {
    const found = await findSlab(await photograph(shapes));
    expect(found?.isSure ?? false).toBe(false);
  });
});

describe('corners that someone has set', () => {
  const photo = { width: 1200, height: 1600 };
  const [a, b, c, d]: Corners = [
    [120.5, 80.25],
    [980, 130],
    [1010, 1490],
    [60, 1530],
  ];

  it('are used when they can be a slab', () => {
    expect(areUsable([a, b, c, d], photo)).toBe(true);
  });

  it.each<[string, Corners]>([
    ['crossed', [b, a, c, d]],
    ['in the other direction', [d, c, b, a]],
    ['not numbers', [[Number.NaN, 0], b, c, d]],
    ['outside the photo', [[-20, 80], b, c, d]],
    [
      'those of something wide',
      [
        [0, 0],
        [1000, 0],
        [1000, 900],
        [0, 900],
      ],
    ],
    [
      'almost one point',
      [
        [500, 500],
        [505, 500],
        [505, 508],
        [500, 508],
      ],
    ],
  ])('are not used when they are %s', (_, corners) => {
    expect(areUsable(corners, photo)).toBe(false);
  });
});
