import type { Corners } from '@app/domain';
import {
  checkLight,
  evenLight,
  lookAround,
  type Raster,
  readLight,
  scaleCorners,
  straighten,
} from '@app/slab';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { addGrain, draw, plain, print, type Shape } from './draw.ts';

// Small photos of drawn cards: 480 x 672 pixels on a table with some grain, and a shadow whose light we know.
const CARD = { x: 130, y: 114, width: 480, height: 672 };
const PHOTO = { width: 740, height: 900 };
const corners: Corners = [
  [CARD.x, CARD.y],
  [CARD.x + CARD.width, CARD.y],
  [CARD.x + CARD.width, CARD.y + CARD.height],
  [CARD.x, CARD.y + CARD.height],
];
const on = (x: number, y: number, width: number, height: number, colour: number): Shape => ({
  x: CARD.x + x,
  y: CARD.y + y,
  width,
  height,
  colour,
});
const paper = on(0, 0, CARD.width, CARD.height, 0xf0eee8);

/** A white border, a picture of some colours, and a plate with a name. */
const usual: Shape[] = [
  paper,
  on(24, 24, 432, 624, 0x2a5cb0),
  on(24, 24, 432, 130, 0xb8242e),
  { ...on(130, 190, 220, 320, 0xd8a878), radius: 110 },
  on(24, 560, 432, 50, 0x1c1c20),
  ...print(CARD.x + 60, CARD.y + 570, 9, 0xe8e8e8),
];

const linear = (v: number) => (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const display = (v: number) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

/** How much light is left at a place of the photo, 0 to 1: of all colours, or of red, green and blue. */
type Light = (x: number, y: number) => number | readonly number[];
/** A shadow with a straight edge through a point. turn: where it lies, in degrees. soft: how wide its edge is. */
interface How {
  less?: number;
  soft?: number;
  /** It ends again so far from its edge, as that of an arm does. */
  wide?: number;
  /** By so much more blue and less red falls into it, from another lamp. */
  tint?: number;
}
const shadow =
  (
    atX: number,
    atY: number,
    turn: number,
    { less = 0.6, soft = 24, wide = 9_999, tint = 0 }: How = {},
  ): Light =>
  (x, y) => {
    const [dx, dy] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
    const depth = (away: number) => {
      const t = Math.max(0, Math.min(1, away / soft + 0.5));
      return t * t * (3 - 2 * t);
    };
    const into = (x - atX) * dx + (y - atY) * dy;
    const deep = depth(into) * depth(wide - into);
    return [1 - tint, 1, 1 + tint].map((colour) => 1 - deep * (1 - (1 - less) * colour));
  };

/** haze: the light that plastic lays over all of it, in a shadow too. */
function photograph(
  shapes: readonly Shape[],
  light: Light = () => 1,
  table = 0x7d6a55,
  haze = 0,
): Raster {
  const photo = plain(PHOTO.width, PHOTO.height, table);
  draw(photo, shapes);
  for (let y = 0; y < photo.height; y += 1) {
    for (let x = 0; x < photo.width; x += 1) {
      const left = [light(x, y)].flat();
      for (let at = (y * photo.width + x) * 3, c = 0; c < 3; c += 1) {
        const share = left[c] ?? left[0] ?? 1;
        photo.data[at + c] = display(Math.min(1, linear(photo.data[at + c] ?? 0) * share + haze));
      }
    }
  }
  addGrain(photo, 4);
  return photo;
}
const finished = (photo: Raster): Raster => {
  const plate = straighten(photo, corners, 'card', 0.4);
  return evenLight(plate, readLight(plate));
};
const looked = (photo: Raster) => checkLight(photo, corners, 'card').shadow;

/** The mean colour of a square on the finished picture. x and y are places on the card. */
function colourAt({ data, width }: Raster, x: number, y: number, size = 8): number[] {
  const k = width / CARD.width;
  const sums = [0, 0, 0];
  let count = 0;
  for (let v = Math.round((y - size / 2) * k); v < (y + size / 2) * k; v += 1) {
    for (let u = Math.round((x - size / 2) * k); u < (x + size / 2) * k; u += 1) {
      const at = (v * width + u) * 3;
      for (const c of [0, 1, 2]) sums[c] = (sums[c] ?? 0) + (data[at + c] ?? 0);
      count += 1;
    }
  }
  return sums.map((sum) => sum / count);
}
const lightAt = (picture: Raster, x: number, y: number, size?: number): number =>
  colourAt(picture, x, y, size).reduce((sum, colour) => sum + colour, 0) / 3;
/** How far two pictures are apart in the worst of many places. */
function worst(a: Raster, b: Raster, where = [20, 460, 20, 650] as const): number {
  let most = 0;
  for (let y = where[2]; y < where[3]; y += 14) {
    for (let x = where[0]; x < where[1]; x += 14) {
      most = Math.max(most, Math.abs(lightAt(a, x, y, 12) - lightAt(b, x, y, 12)));
    }
  }
  return most;
}

describe('a shadow on a card', () => {
  const across = shadow(400, 420, 25);

  it('is seen, and taken back as if it had never been there', () => {
    const truth = finished(photograph(usual));
    for (const light of [
      across,
      shadow(380, 500, 80, { less: 0.5, soft: 30 }),
      shadow(360, 450, 60, { less: 0.5, soft: 24 }),
    ]) {
      const photo = photograph(usual, light);
      expect(looked(photo)).toBe('lightened');
      const plate = straighten(photo, corners, 'card', 0.4);
      const { shade: _, ...asBefore } = readLight(plate);
      expect(worst(evenLight(plate, asBefore), truth)).toBeGreaterThan(45);
      expect(worst(finished(photo), truth)).toBeLessThan(14);
    }
  });

  it('leaves no line where its edge was', () => {
    const plain = finished(photograph([paper], shadow(370, 450, 30)));
    const lights: number[] = [];
    // Across the edge, in small steps.
    for (let away = -90; away <= 90; away += 3) {
      const [x, y] = [240 + away * Math.cos(Math.PI / 6), 336 + away * Math.sin(Math.PI / 6)];
      lights.push(lightAt(plain, x, y, 10));
    }
    expect(Math.max(...lights) - Math.min(...lights)).toBeLessThan(9);
  });

  it('is seen, too, when it ends on the card, and then the picture stays as it is', () => {
    // A finger that comes from the right.
    const finger: Light = (x, y) => {
      const away = Math.hypot(Math.min(0, x - 400), y - 420);
      const t = Math.max(0, Math.min(1, (70 - away) / 14 + 0.5));
      return 1 - 0.65 * t;
    };
    const photo = photograph(usual, finger);
    expect(looked(photo)).toBe('left');
    expect(readLight(straighten(photo, corners, 'card', 0.4)).shade).toBeUndefined();
  });

  it('of an arm stays when its second edge crosses only a corner of the card', () => {
    // It is hardly seen there, and without it the corner would become much too light.
    const grey: Shape[] = [
      on(0, 0, CARD.width, CARD.height, 0xa9a9a7),
      on(290, 0, 80, CARD.height, 0xe6e6e4),
      ...print(CARD.x + 40, CARD.y + 110, 12),
    ];
    const cards = { grey, usual, white: [paper, ...print(CARD.x + 160, CARD.y + 300, 10)] };
    for (const [name, card] of Object.entries(cards)) {
      for (const soft of [10, 20]) {
        const photo = photograph(
          card,
          shadow(276, 241, 229, { less: 0.42, soft, wide: 164 }),
          0x222326,
        );
        expect(looked(photo), `${name} ${soft}`).toBe('left');
      }
    }
  });

  it('is seen in the light of two lamps, too, and no part of the card gets another colour', () => {
    // A warm lamp, and a window whose light still falls into the shadow. Or the other way round.
    const white = [paper, ...print(CARD.x + 160, CARD.y + 300, 10)];
    for (const [name, card, light] of [
      ['usual', usual, shadow(380, 500, 80, { soft: 14, tint: 0.3 })],
      ['white', white, shadow(400, 420, 25, { soft: 30, tint: 0.3 })],
      ['white', white, shadow(380, 500, 80, { soft: 14, tint: -0.2 })],
    ] as const) {
      const photo = photograph(card, light);
      expect(looked(photo), `${name}`).toBe('lightened');
      const [picture, truth] = [finished(photo), finished(photograph(card))];
      for (const [x, y] of [
        [12, 60],
        [12, 630],
        [240, 12],
        [240, 660],
        [468, 340],
      ] as const) {
        const off = colourAt(picture, x, y, 16).map((value, c) =>
          Math.abs(value - (colourAt(truth, x, y, 16)[c] ?? 0)),
        );
        expect(Math.max(...off), `${name} at ${x}, ${y}`).toBeLessThan(10);
      }
    }
  });

  it('stays when one side of it would look different: haze takes less from a strong colour', () => {
    const yellow = [paper, on(24, 24, 432, 400, 0xf2dc3a), on(24, 424, 432, 224, 0x2c6a34)];
    for (const light of [
      shadow(400, 420, 25, { less: 0.58 }),
      shadow(360, 330, 250, { less: 0.58 }),
    ]) {
      expect(looked(photograph(yellow, light, 0xe4e2dc, 0.02))).toBe('left');
    }
  });

  it('stays when a white border would get two colours, however large the blue field in it is', () => {
    const blue = [on(0, 0, CARD.width, CARD.height, 0xf4f2ea), on(23, 23, 434, 626, 0x284a9c)];
    const photo = photograph(blue, undefined, 0x4a5a6a);
    // A camera makes dark colours a little darker or lighter than light alone would. Here the red in the blue.
    const light = shadow(370, 480, 117, { less: 0.45, soft: 20 });
    for (let y = 0; y < photo.height; y += 1) {
      for (let x = 0; x < photo.width; x += 1) {
        const [share = 1] = [light(x, y)].flat();
        for (let at = (y * photo.width + x) * 3, c = 0; c < 3; c += 1) {
          photo.data[at + c] = (photo.data[at + c] ?? 0) * share ** (1 / 2.2);
        }
      }
    }
    expect(looked(photo)).toBe('left');
  });

  it('is looked for once: a small picture gets what was found on the whole photo', async () => {
    const whole = photograph(usual, across);
    const { data, ...raw } = whole;
    const small: Raster = { data: new Uint8Array(), width: 260, height: 316, channels: 3 };
    small.data = await sharp(data, { raw }).resize(small.width, small.height).raw().toBuffer();
    const at = scaleCorners(corners, whole, small);
    const plate = straighten(small, at, 'card', 0.2, lookAround(whole, corners, 'card'));
    const { shade } = readLight(straighten(whole, corners, 'card'));
    expect(shade).toBeDefined();
    expect(readLight(plate).shade).toEqual(shade);
  });

  it('is not a card in two tones, one with a dark half, a dark one or a dim photo', () => {
    const diagonal = (x: number, y: number) => x - 370 > 0.6 * (y - 450);
    const cards: [Shape[], Light?][] = [
      [usual],
      [usual, () => 0.3],
      [[paper, on(24, 330, 432, 318, 0x22242c), on(24, 24, 432, 306, 0x9cc0e0)]],
      [
        [
          on(0, 0, CARD.width, CARD.height, 0x1c1c1f),
          ...print(CARD.x + 60, CARD.y + 570, 9, 0xd0d0d0),
        ],
      ],
      // Two tones that meet along a line from rim to rim. Next to the card nothing changes there.
      [[paper], (x, y) => (diagonal(x, y) && inCard(x, y) ? 0.45 : 1)],
    ];
    for (const [index, [shapes, light]] of cards.entries()) {
      for (const table of [0x7d6a55, 0xe4e2dc, 0x222326]) {
        expect(looked(photograph(shapes, light, table)), `${index} on ${table}`).toBe('none');
      }
    }
  });

  it('takes nothing with it that is on the card: scratches, a crease, a stain and a worn corner', () => {
    const worn: Shape[] = [
      ...usual,
      ...[
        [70, 220, 2, 90, 0xffffff],
        [400, 240, 2, 90, 0x101014],
        [80, 470, 60, 2, 0xffffff],
        [380, 520, 60, 2, 0x101014],
      ].map(([x = 0, y = 0, width = 0, height = 0, colour = 0]) => ({
        ...on(x, y, width, height, colour),
        opacity: 0.35,
      })),
      // A stain, and a corner where the paper shows.
      { ...on(320, 440, 70, 60, 0x5a4020), radius: 28, opacity: 0.3 },
      { ...on(464, 0, 16, 16, 0x9a9284) },
    ];
    const without = finished(photograph(worn));
    const photo = photograph(worn, across);
    expect(looked(photo)).toBe('lightened');
    const plate = straighten(photo, corners, 'card', 0.4);
    const { shade: _, ...asBefore } = readLight(plate);
    const [under, dark] = [finished(photo), evenLight(plate, asBefore)];
    /** How much a place differs from the one next to it. */
    const contrast = (
      picture: Raster,
      a: readonly [number, number],
      b: readonly [number, number],
    ) => Math.abs(lightAt(picture, ...a, 3) - lightAt(picture, ...b, 3));
    for (const [a, b] of [
      [
        [71, 265],
        [79, 265],
      ],
      [
        [401, 285],
        [393, 285],
      ],
      [
        [110, 471],
        [110, 479],
      ],
      [
        [410, 521],
        [410, 529],
      ],
      [
        [355, 470],
        [355, 520],
      ],
      [
        [472, 8],
        [472, 40],
      ],
    ] as const) {
      const [good, now] = [contrast(without, a, b), contrast(under, a, b)];
      expect(good).toBeGreaterThan(5);
      expect(now, `at ${a.join()}`).toBeGreaterThan(contrast(dark, a, b) - 1);
      expect(now, `at ${a.join()}`).toBeGreaterThan(0.75 * good);
    }
  });
});

const inCard = (x: number, y: number) =>
  x >= CARD.x && y >= CARD.y && x < CARD.x + CARD.width && y < CARD.y + CARD.height;
