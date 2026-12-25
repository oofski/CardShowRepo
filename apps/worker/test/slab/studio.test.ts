import { type Corners, DEFAULT_STUDIO_SETTINGS } from '@app/domain';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { encode } from '../../src/photos/encode.ts';
import { project, type Raster, rectangleToCorners } from '../../src/photos/slab/geometry.ts';
import { compose, plateSize } from '../../src/photos/slab/studio.ts';
import { warp } from '../../src/photos/slab/warp.ts';
import { draw, plain } from './draw.ts';

async function noise(width: number, height: number, sigma: number): Promise<Raster> {
  const create = { width, height, channels: 3, background: '#808080' } as const;
  const picture = sharp({ create: { ...create, noise: { type: 'gaussian', mean: 128, sigma } } });
  return { data: await picture.raw().toBuffer(), width, height, channels: 3 };
}

describe('straightening', () => {
  it('maps the rectangle to the four corners', () => {
    const corners: Corners = [
      [120.5, 80.25],
      [980, 130],
      [1010, 1490],
      [60, 1530],
    ];
    const matrix = rectangleToCorners(1200, 1980, corners);
    const places = [
      [0, 0],
      [1200, 0],
      [1200, 1980],
      [0, 1980],
    ] as const;
    for (const [index, [x, y]] of places.entries()) {
      const [atX, atY] = project(matrix, x, y);
      expect(atX).toBeCloseTo(corners[index]?.[0] ?? 0, 6);
      expect(atY).toBeCloseTo(corners[index]?.[1] ?? 0, 6);
    }
  });

  it('changes nothing in a picture that is straight', async () => {
    const picture = await noise(300, 400, 40);
    const same = warp(
      picture,
      [
        [0, 0],
        [300, 0],
        [300, 400],
        [0, 400],
      ],
      300,
      400,
    );
    expect(Buffer.compare(same.data, picture.data)).toBe(0);
  });
});

describe('the studio', () => {
  const at = ({ data, width }: Raster, x: number, y: number) => [
    ...data.subarray((y * width + x) * 3, (y * width + x) * 3 + 3),
  ];

  it('has every slab at the same place, whatever its corners are like', async () => {
    for (const radius of [30, 80]) {
      const plate = plain(plateSize.width, plateSize.height, 0x777777);
      draw(plate, [{ x: 0, y: 0, ...plateSize, radius, colour: 0x5a5a5a }]);
      const picture = await compose(plate, { ...DEFAULT_STUDIO_SETTINGS, bevelHighlight: false });
      expect([picture.width, picture.height]).toEqual([1440, 2200]);
      const inside = (x: number, y: number) => at(picture, x, y).every((value) => value === 0x5a);
      expect([inside(121, 1100), inside(124, 1100)]).toEqual([false, true]);
      expect([inside(1315, 1100), inside(1318, 1100)]).toEqual([true, false]);
      expect([inside(720, 111), inside(720, 114)]).toEqual([false, true]);
      expect([inside(720, 2085), inside(720, 2088)]).toEqual([true, false]);
    }
  });

  it('is grey or white, with or without a shadow', async () => {
    const plate = plain(plateSize.width, plateSize.height, 0x5a5a5a);
    const [under, corner] = [
      [720, 2110],
      [5, 5],
    ] as const;
    const white = await compose(plate, {
      ...DEFAULT_STUDIO_SETTINGS,
      backdrop: 'white',
      shadowIntensity: 0,
    });
    expect([at(white, ...under), at(white, ...corner)]).toEqual([
      [255, 255, 255],
      [255, 255, 255],
    ]);
    const grey = await compose(plate, DEFAULT_STUDIO_SETTINGS);
    expect(at(grey, ...corner)).toEqual([0xec, 0xee, 0xf2]);
    expect(at(grey, ...under)[0]).toBeLessThan(230);
  });
});

describe('the size of a file', () => {
  it('is kept by a lower quality', async () => {
    const picture = await noise(600, 900, 30);
    const { file, quality } = await encode(picture, { quality: 86, mostBytes: 150_000 });
    expect(file.length).toBeLessThanOrEqual(150_000);
    expect(quality).toBeLessThan(86);
  });

  it('is a reason to refuse a photo that has only grain', async () => {
    const picture = await noise(600, 900, 30);
    const work = encode(picture, { quality: 86, mostBytes: 5_000 });
    await expect(work).rejects.toMatchObject({ problem: 'too_grainy' });
  });
});
