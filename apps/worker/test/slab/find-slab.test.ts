import type { Corners } from '@app/domain';
import { describe, expect, it } from 'vitest';

import { decodePhoto } from '../../src/photos/decode.ts';
import { areUsable, findSlab } from '../../src/photos/slab/find-slab.ts';
import { cornersAt, photograph, psaLabel, type Shape, slab, toJpeg } from './draw.ts';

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

  // JPEG stores colours in blocks of 16 pixels. Next to a straight slab their border looks like its edge.
  it.each([
    [0x5a4632, 345, 330],
    [0x2f6b3a, 341, 327],
    [0x7a1f2b, 337, 322],
    [0x24416b, 352, 336],
  ])('is not misled by the blocks of a JPEG on the table %i', async (table, x, y) => {
    const file = await toJpeg(
      await photograph(slab(x, y, psaLabel('84512277')), { table, grain: 0 }),
    );
    const found = await findSlab(await decodePhoto(file));
    expect(found?.isSure).toBe(true);
    for (const [index, [atX, atY]] of cornersAt(x, y).entries()) {
      const [foundX = 0, foundY = 0] = found?.corners[index] ?? [];
      expect(Math.hypot(foundX - atX, foundY - atY)).toBeLessThan(2);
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
    [
      'a rim that is as bright as the table and has another colour',
      [
        { x: 345, y: 330, width: 810, height: 1340, radius: 30, colour: 0x474f42 },
        { x: 361, y: 346, width: 778, height: 1308, radius: 20, colour: 0x8a8a8a, outline: 3 },
        { x: 415, y: 390, width: 670, height: 200, colour: 0xfafaf6 },
        { x: 433, y: 725, width: 635, height: 889, radius: 25, colour: 0x284a9c },
      ],
    ],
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
