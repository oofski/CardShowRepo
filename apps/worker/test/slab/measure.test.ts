import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import type { Raster } from '../../src/photos/slab/geometry.ts';
import {
  measureBlur,
  measureGlare,
  slabWidth,
  warningsFor,
} from '../../src/photos/slab/measure.ts';
import { addGrain, draw, plain, print } from './draw.ts';

interface Options {
  paper?: number;
  ink?: number;
  card?: number;
  blur?: number;
  /** The share of the light that is left. */
  light?: number;
}
/** A straightened slab with print on its label. */
async function plate({
  paper = 0xfbfbf9,
  ink = 0x141414,
  card = 0xf0b400,
  blur = 0,
  light = 0.9,
}: Options = {}): Promise<Raster> {
  const picture = plain(1200, 1980, 0x777777);
  draw(picture, [
    { x: 90, y: 62, width: 1020, height: 288, colour: paper },
    ...[90, 150, 210, 270].flatMap((y) => print(130, y, 36, ink)),
    { x: 133, y: 480, width: 934, height: 1303, colour: card },
  ]);
  // A lens mixes light, and not the numbers of sRGB. So it is blurred with 16 bits of light. Only the part
  // with the label, because that takes long.
  const raw = { width: 1200, height: 420, channels: 3 } as const;
  const top = picture.data.subarray(0, raw.width * raw.height * 3);
  const linear = Uint16Array.from(top, (value) => (TO_LIGHT[value] ?? 0) * light);
  let photo = sharp(linear, { raw });
  if (blur > 0) photo = photo.blur({ sigma: blur, minAmplitude: 0.01 });
  const bytes = await photo.toColourspace('rgb16').raw({ depth: 'ushort' }).toBuffer();
  const result = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
  top.set(Uint8Array.from(result, (value) => FROM_LIGHT[value] ?? 0));
  return picture;
}
const TO_LIGHT = Float64Array.from({ length: 256 }, (_, value) => 65_535 * (value / 255) ** 2.2);
const FROM_LIGHT = Uint8Array.from(
  { length: 65_536 },
  (_, value) => 255 * (value / 65_535) ** (1 / 2.2),
);

describe('how blurred a label is', () => {
  it.each<[string, Options]>([
    ['a white label', {}],
    ['a red label', { paper: 0xb3202c, ink: 0xfdf3e4, card: 0xffffff }],
    ['a black label', { paper: 0x17181b, ink: 0xd8b45a, card: 0x101114 }],
    ['a dark photo', { light: 0.4 }],
  ])('is measured on %s', async (_, options) => {
    for (const blur of [0.8, 1.8, 2.5, 3.5]) {
      const measured = measureBlur(await plate({ ...options, blur })) ?? 0;
      expect(Math.abs(measured - blur)).toBeLessThan(0.65);
    }
  });

  it('is not known without print', () => {
    const empty = plain(1200, 1980, 0x808080);
    expect(measureBlur(empty)).toBeUndefined();
    // One sharp line, such as the edge of a table, is not a label.
    draw(empty, [{ x: 0, y: 0, width: 1200, height: 200, colour: 0xffffff }]);
    expect(measureBlur(empty)).toBeUndefined();
  });

  it('is never small for a photo that is dim, noisy and blurred', async () => {
    const picture = await plate({ blur: 5, light: 0.25 });
    addGrain(picture, 26);
    expect(measureBlur(picture) ?? Infinity).toBeGreaterThan(2.2);
  });
});

describe('glare', () => {
  const glareOf = (colour: number) => measureGlare(plain(1200, 1980, colour));

  it('is a white patch on the label or the card', async () => {
    const picture = await plate();
    expect(measureGlare(picture)).toEqual({ label: 0, card: 0 });
    draw(picture, [{ x: 300, y: 60, width: 100, height: 300, colour: 0xffffff }]);
    expect(measureGlare(picture)).toMatchObject({ card: 0 });
    expect(measureGlare(picture).label).toBeGreaterThan(0.05);
  });

  it('can have the colour of the lamp, but a yellow card is not glare', () => {
    expect(glareOf(0xffffda)).toEqual({ label: 1, card: 1 });
    expect(glareOf(0xeeffff)).toEqual({ label: 1, card: 1 });
    expect(glareOf(0xfffc3c)).toEqual({ label: 0, card: 0 });
  });
});

it('takes the shortest side as the width of the slab', () => {
  const width = (top: number, right: number, bottom: number, left: number) =>
    slabWidth([
      [0, 0],
      [top, 0],
      [bottom, right],
      [0, left],
    ]);
  expect(width(1000, 1650, 1000, 1650)).toBe(1000);
  expect(width(800, 1650, 1000, 1650)).toBe(800);
  expect(width(1000, 1650, 1000, 990)).toBeCloseTo(600);
});

it('asks for a better photo, for each reason', () => {
  const good = { width: 1100, blur: 1.1, labelGlare: 0, cardGlare: 0 };
  expect(warningsFor(good)).toEqual([]);
  expect(warningsFor({ ...good, width: 899 })).toEqual(['too_small']);
  expect(warningsFor({ ...good, blur: 2.3 })).toEqual(['blurred']);
  expect(warningsFor({ ...good, blur: null })).toEqual(['no_label']);
  expect(warningsFor({ ...good, labelGlare: 0.04 })).toEqual(['glare']);
  expect(warningsFor({ ...good, cardGlare: 0.05 })).toEqual(['glare']);
});
