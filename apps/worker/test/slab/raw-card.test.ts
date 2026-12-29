import type { Corners } from '@app/domain';
import { areUsable, plateSize, shapeOf, STAGE } from '@app/slab';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { makePictures, type PictureRequest } from '../../src/photos/pictures.ts';
import { findSlab } from '../../src/photos/slab/find-slab.ts';
import { DEFAULT_STUDIO_SETTINGS } from '@app/domain';
import { CARD, cornersAt, photograph, rawCard, toJpeg } from './draw.ts';

const PHOTO = { width: 1_500, height: 2_000 };
const at = (x: number, y: number, width: number, height: number): Corners => [
  [x, y],
  [x + width, y],
  [x + width, y + height],
  [x, y + height],
];
/** Infinity when nothing was found. */
const farthest = (a: Corners | undefined, b: Corners) =>
  a === undefined
    ? Infinity
    : Math.max(
        ...a.map(([x, y], index) => Math.hypot(x - (b[index]?.[0] ?? 0), y - (b[index]?.[1] ?? 0))),
      );

const boxOf = ([[x, y], , [right, bottom]]: Corners) => ({
  x,
  y,
  width: right - x,
  height: bottom - y,
});

async function picturesOf(shape: 'card' | 'slab', file: Buffer, corners: Corners | null = null) {
  const reports: Parameters<Parameters<typeof makePictures>[1]>[0][] = [];
  const request: PictureRequest = {
    file,
    slab: {
      shape,
      number: null,
      corners: corners && { state: 'set', corners },
      settings: DEFAULT_STUDIO_SETTINGS,
    },
  };
  await makePictures(request, (report) => reports.push(report));
  const [first] = reports;
  if (first === undefined || !('pictures' in first)) throw new Error('No pictures');
  return first.pictures;
}
async function colourAt(file: Uint8Array, x: number, y: number): Promise<number[]> {
  const { data } = await sharp(file)
    .extract({ left: x, top: y, width: 1, height: 1 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [...data.subarray(0, 3)];
}

describe('a card without a case', () => {
  it('is found upright and on its side, and a slab is still none', async () => {
    const upright = await findSlab(await photograph(rawCard(300, 370)), 'card');
    expect(upright?.isSure).toBe(true);
    expect(farthest(upright?.corners, at(300, 370, CARD.width, CARD.height))).toBeLessThan(6);
    const lying = await findSlab(await photograph(rawCard(120, 550, true)), 'card');
    expect(farthest(lying?.corners, at(120, 550, CARD.height, CARD.width))).toBeLessThan(6);
    const box = { x: 80, y: 600, width: 1_340, height: 810 };
    const label = { x: 1_160, y: 670, width: 200, height: 670, colour: 0xfafaf6 };
    const onItsSide = await findSlab(
      await photograph([{ ...box, radius: 30, colour: 0x9a9a9a }, label]),
      'card',
    );
    expect(farthest(onItsSide?.corners, at(80, 600, 1_340, 810))).toBeLessThan(6);
    // Whoever looks for a slab must not take the card for one.
    expect((await findSlab(await photograph(rawCard(300, 370))))?.isSure ?? false).toBe(false);
  });

  it('keeps its shape: a usual one, one on its side, an old narrow one, and in a slab', () => {
    const ratio = (corners: Corners) => {
      const { width, height } = plateSize(corners, PHOTO, 'card');
      expect(width).toBeLessThan(STAGE.width);
      expect(height).toBeLessThan(STAGE.height);
      return height / width;
    };
    expect(ratio(at(300, 300, 900, 1_290))).toBeCloseTo(1.4, 2); // nearly a usual one
    expect(ratio(at(100, 300, 1_260, 900))).toBeCloseTo(1 / 1.4, 2);
    expect(ratio(at(300, 200, 800, 1_500))).toBeCloseTo(1.875, 1);
    expect(shapeOf(at(300, 300, 900, 1_260), PHOTO)).toBe('card');
    expect(shapeOf(cornersAt(345, 330), PHOTO)).toBe('slab');
    expect(plateSize(cornersAt(345, 330), PHOTO, 'slab')).toEqual({ width: 1_200, height: 1_980 });
  });

  it('takes corners of any card, but not of a line', () => {
    expect(areUsable(at(100, 300, 1_260, 900), PHOTO)).toBe(false);
    expect(areUsable(at(100, 300, 1_260, 900), PHOTO, 'card')).toBe(true);
    expect(areUsable(at(100, 300, 1_300, 300), PHOTO, 'card')).toBe(false);
  });

  it('stands in the middle of the stage, with nothing of the table around it', async () => {
    const file = await toJpeg(await photograph(rawCard(300, 370)));
    const { large, original, checks, corners } = await picturesOf('card', file);
    expect([checks?.cornerState, corners]).toEqual(['found', null]);
    expect(original).toMatchObject({ type: 'image/jpeg' }); // so that somebody can set its corners later
    expect(await sharp(large).metadata()).toMatchObject({ width: 1_440, height: 2_200 });
    const [blue, stage] = [await colourAt(large, 720, 1_500), await colourAt(large, 60, 1_100)];
    expect(blue[2]).toBeGreaterThan((blue[0] ?? 0) + 60);
    expect(Math.min(...stage)).toBeGreaterThan(225); // light, and not the brown table
    // Just inside its edge there is the white of the card, and just outside the stage.
    expect(Math.min(...(await colourAt(large, 720, 320 + 25)))).toBeGreaterThan(190);
  });

  it('is never stretched into a slab, whatever somebody says that it is', async () => {
    const file = await toJpeg(await photograph(rawCard(300, 370)));
    const set = at(300, 370, CARD.width, CARD.height);
    const { large, corners } = await picturesOf('slab', file, set);
    expect(corners).toEqual(set);
    // Above a card there is the stage, where a slab would already be.
    expect(Math.min(...(await colourAt(large, 720, 200)))).toBeGreaterThan(225);
  });

  it('stays as it was shown when it is graded: a wide card, and a slab on its side', async () => {
    // The photo comes first, so the seller has seen the picture before they say that it is graded.
    const wide = at(120, 550, CARD.height, CARD.width);
    const file = await toJpeg(await photograph(rawCard(120, 550, true)));
    const card = await picturesOf('slab', file, wide);
    expect([card.checks?.cornerState, card.corners]).toEqual(['set', wide]);
    expect(card.checks?.warnings).toEqual([]); // it is as large as the photo allows
    expect(Math.min(...(await colourAt(card.large, 720, 400)))).toBeGreaterThan(225);

    const lying = at(80, 600, 1_340, 810);
    const slabFile = await toJpeg(
      await photograph([{ ...boxOf(lying), radius: 30, colour: 0x9a9a9a }]),
    );
    const found = await picturesOf('slab', slabFile, lying);
    expect([found.checks?.cornerState, found.corners]).toEqual(['set', lying]);
  });

  it('does not change its shape because of a few pixels', () => {
    // Taken from below at 25 degrees with the main camera: each focal length gives right angles.
    const tilted = (width: number, height: number): Corners => {
      const [focal, angle, far] = [1_500, (25 * Math.PI) / 180, 2_600];
      const point = (x: number, y: number): readonly [number, number] => {
        const z = far + y * Math.sin(angle);
        return [750 + (focal * x) / z, 1_000 + (focal * y * Math.cos(angle)) / z];
      };
      const [w, h] = [width / 2, height / 2];
      return [point(-w, -h), point(w, -h), point(w, h), point(-w, h)];
    };
    const off = [-4, 0, 4];
    for (const a of off) {
      for (const b of off) {
        const nudge = ([p, q, r, s]: Corners): Corners => [
          [p[0] + a, p[1] + b],
          [q[0] + b, q[1] - a],
          [r[0] - a, r[1] + b],
          [s[0] - b, s[1] - a],
        ];
        const card = plateSize(nudge(tilted(1_250, 1_750)), PHOTO, 'card');
        expect(card.height / card.width).toBeCloseTo(1.4, 1);
        expect(shapeOf(nudge(tilted(1_250, 2_063)), PHOTO)).toBe('slab');
      }
    }
  });

  it('shows the whole photo when nobody knows where it is', async () => {
    const file = await toJpeg(await photograph([], { grain: 0 }));
    const { large, checks } = await picturesOf('card', file);
    expect(checks?.cornerState).toBe('not_found');
    expect(await sharp(large).metadata()).toMatchObject({ width: 1_200, height: 1_600 });
  });
});
