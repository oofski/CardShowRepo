import { type Cut, DEFAULT_STUDIO_SETTINGS } from '@app/domain';
import {
  cardSizes,
  compose,
  findCut,
  present,
  type Raster,
  type Shape,
  type Size,
  SLAB,
  straighten,
  warp,
} from '@app/slab';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { encode } from '../../src/photos/encode.ts';
import { draw, plain } from './draw.ts';
import { oldStage } from './old-stage.ts';
import { type Card, photographScene } from './scenes.ts';

// A page shows only the slab or the card of a studio picture, and not the ground around it (D82). So the picture has to say
// where they are, to the pixel: too far inside cuts off a part of the card, and too far outside leaves a grey line.

const GREEN = 0x00ff00;
/** As they are on the stage, with the radius of their corners in pixels. */
const PLATES: [name: string, Shape, Size, radius: number][] = [
  ['a slab', 'slab', SLAB, 44],
  ['a slab with rounder corners', 'slab', SLAB, 80],
  ['an upright card', 'card', { width: 1_200, height: 1_680 }, 0],
  ['a wide card', 'card', { width: 1_300, height: 929 }, 0],
  ['an old and narrow card', 'card', { width: 1_043, height: 1_900 }, 0],
  ['a toploader', 'card', { width: 1_200, height: 1_600 }, 0],
  ['a card of a game', 'card', { width: 1_200, height: 1_680 }, 56],
];

/** How many pixels a place lies outside of the cut, negative inside. x and y are those of the middle of a pixel. */
function outside(cut: Cut, { width, height }: Size, x: number, y: number): number {
  const [across, down] = [cut.width * width, cut.height * height];
  const radius = cut.radius * across;
  const qx = Math.abs(x - cut.left * width - across / 2) - across / 2 + radius;
  const qy = Math.abs(y - cut.top * height - down / 2) - down / 2 + radius;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - radius;
}

/** How many pixels of the card nobody sees, and how many of the ground somebody does: whole ones, at the sides and corners. */
function compare(picture: Raster, cut: Cut): { lost: number; ground: number } {
  const { data, width, height } = picture;
  let [lost, ground] = [0, 0];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 3;
      const [red = 0, green = 0] = data.subarray(at, at + 2);
      const away = outside(cut, picture, x + 0.5, y + 0.5);
      if (green - red > 128 && away > 0.5) lost += 1;
      if (green - red < 64 && away < -0.5) ground += 1;
    }
  }
  return { lost, ground };
}

describe('a new picture says where the card is', () => {
  it.each(PLATES)('%s: nothing of it is lost, and no ground is left', async (_, shape, size, r) => {
    const plate = plain(size.width, size.height, 0x5a4632);
    draw(plate, [{ x: 0, y: 0, ...size, radius: r, colour: GREEN }]);
    const settings = { ...DEFAULT_STUDIO_SETTINGS, bevelHighlight: false };
    const { cut, ...picture } = compose(plate, settings, shape);
    const aspect = (size.width - 4) / (size.height - 4);
    expect(cut).toMatchObject({ shape, aspect: expect.closeTo(aspect, 4) as number });
    const [left, right] = [cut.left * 1_440, (cut.left + cut.width) * 1_440];
    const [top, bottom] = [cut.top * 2_200, (cut.top + cut.height) * 2_200];
    // At each side the first pixel inside is the card, and the last one outside the ground.
    const at = (x: number, y: number) => {
      const start = (Math.floor(y) * 1_440 + Math.floor(x)) * 3;
      const [red = 0, middle = 0, blue = 0] = picture.data.subarray(start, start + 3);
      return Math.abs(red - middle) < 8 && Math.abs(middle - blue) < 8 && red > 160
        ? 'ground'
        : 'card';
    };
    for (const [x, y, dx, dy] of [
      [left, 1_100, 1, 0],
      [right, 1_100, -1, 0],
      [720, top, 0, 1],
      [720, bottom, 0, -1],
    ] as const) {
      expect([at(x - dx / 2, y - dy / 2), at(x + dx / 2, y + dy / 2)]).toEqual(['ground', 'card']);
    }
    // The outermost pixels of a slab have no colour, on purpose, so only a card can be told from the ground everywhere.
    if (shape === 'slab') return;
    expect(compare(picture, cut)).toEqual({ lost: 0, ground: 0 });
    const small = await sharp(picture.data, { raw: { width: 1_440, height: 2_200, channels: 3 } })
      .resize(600, 917)
      .raw()
      .toBuffer();
    // A pixel of the small one can be half card and half ground.
    expect(compare({ data: small, width: 600, height: 917, channels: 3 }, cut)).toEqual({
      lost: 0,
      ground: 0,
    });
  });

  it('is the same at every size, because the phone makes a small one', () => {
    const plate = plain(1_200, 1_680, GREEN);
    const half = plain(600, 840, GREEN);
    expect(compose(half, DEFAULT_STUDIO_SETTINGS, 'card', 0.5).cut).toEqual(
      compose(plate, DEFAULT_STUDIO_SETTINGS, 'card').cut,
    );
  });
});

/** The large picture as it is in the storage: a file, opened again. */
async function store(picture: Raster): Promise<Raster> {
  const { file } = await encode(picture, { quality: 86, mostBytes: 450_000 });
  const data = await sharp(file).removeAlpha().raw().toBuffer();
  return { data, width: picture.width, height: picture.height, channels: 3 };
}
const px = ({ left, top, width, height }: Cut) =>
  [left * 1_440, top * 2_200, width * 1_440, height * 2_200].map(Math.round);
/** What one sees of a plate that stands in the middle of the stage. */
const seen = ({ width, height }: Size) => [
  Math.round((1_440 - width) / 2) + 2,
  Math.round((2_200 - height) / 2) + 2,
  width - 4,
  height - 4,
];

describe('a picture from before, which does not say it', () => {
  const BORDERS: [name: string, Card][] = [
    ['a white border', { border: 0xf6f5f2 }],
    ['a black border', { border: 0x161618, look: 'dark' }],
    ['a border as grey as the shadow', { border: 0xc9cbd0 }],
    ['no border', {}],
  ];
  it.each(BORDERS)('finds a card with %s on both kinds of stage', async (_, card) => {
    const { photo, corners } = await photographScene({ ground: 'wood', card, seed: 4 });
    const sizes = cardSizes(corners, photo);
    expect(sizes).toEqual([
      { width: 1_200, height: 1_680 },
      { width: 1_120, height: 1_568 },
    ]);
    const now = present(straighten(photo, corners, 'card'), DEFAULT_STUDIO_SETTINGS, 'card');
    expect(findCut(await store(now), sizes, 'card')).toEqual(now.cut);

    const old = await oldStage(warp(photo, corners, 1_120, 1_568), 'card', 7);
    const found = findCut(await store(old), sizes, 'card');
    expect(found && px(found)).toEqual(seen({ width: 1_120, height: 1_568 }));
    expect(found?.radius).toBeCloseTo(5 / 1_116, 4);
    // Each of the two sizes alone fits only its own picture.
    for (const size of sizes) {
      const both = [findCut(now, [size], 'card'), findCut(old, [size], 'card')];
      expect(both.filter((one) => one !== null)).toHaveLength(1);
    }
  });

  it.each([30, 52, 80])('finds a slab whose corners have a radius of %i', async (radius) => {
    const plate = plain(SLAB.width, SLAB.height, 0x5a5a5e);
    draw(plate, [{ x: 90, y: 90, width: 1_020, height: 300, colour: 0xfafaf6 }]);
    const old = await store(await oldStage(plate, 'slab', radius));
    const found = findCut(old, [SLAB], 'slab');
    expect(found && px(found)).toEqual(seen(SLAB));
    // Rather a hair of ground than a piece of the slab: never rounder than it is, and 2 pixels sharper at most.
    const seenRadius = (found?.radius ?? 0) * 1_196;
    expect(seenRadius).toBeLessThanOrEqual(radius - 1.9);
    expect(seenRadius).toBeGreaterThanOrEqual(radius - 4.1);
  });

  it('says nothing when the corners and the picture do not agree', async () => {
    const { photo, corners } = await photographScene({
      ground: 'wood',
      card: { border: 0xf6f5f2 },
    });
    const { cut: _, ...picture } = present(
      straighten(photo, corners, 'card'),
      DEFAULT_STUDIO_SETTINGS,
      'card',
    );
    const wrong = [
      { width: 1_120, height: 1_568 },
      { width: 1_208, height: 1_688 },
      { width: 1_192, height: 1_672 },
      { width: 1_300, height: 929 },
      SLAB,
    ];
    for (const size of wrong) expect(findCut(picture, [size], 'card')).toBeNull();
    // A whole photo, as it shows when nobody was sure, also when it has the size of the stage.
    const whole = await sharp(photo.data, { raw: { width: 1_500, height: 2_000, channels: 3 } })
      .resize(1_440, 2_200, { fit: 'fill' })
      .raw()
      .toBuffer();
    for (const data of [whole, plain(1_440, 2_200, 0xf5f6f8).data]) {
      expect(
        findCut({ data, width: 1_440, height: 2_200, channels: 3 }, [SLAB], 'slab'),
      ).toBeNull();
    }
    expect(findCut(photo, cardSizes(corners, photo), 'card')).toBeNull();
  });
});
