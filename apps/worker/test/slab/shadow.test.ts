import type { Corners } from '@app/domain';
import { checkLight, evenLight, type Raster, readLight, straighten } from '@app/slab';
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

/** How much light is left at a place of the photo, 0 to 1. */
type Light = (x: number, y: number) => number;
/** A shadow with a straight edge through a point. turn: where it lies, in degrees. soft: how wide its edge is. */
const shadow =
  (atX: number, atY: number, turn: number, { less = 0.6, soft = 24 } = {}): Light =>
  (x, y) => {
    const [dx, dy] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
    const t = Math.max(0, Math.min(1, ((x - atX) * dx + (y - atY) * dy) / soft + 0.5));
    return 1 - less * t * t * (3 - 2 * t);
  };

function photograph(shapes: readonly Shape[], light: Light = () => 1, table = 0x7d6a55): Raster {
  const photo = plain(PHOTO.width, PHOTO.height, table);
  draw(photo, shapes);
  for (let y = 0; y < photo.height; y += 1) {
    for (let x = 0; x < photo.width; x += 1) {
      const left = light(x, y);
      for (let at = (y * photo.width + x) * 3, c = 0; c < 3; c += 1) {
        photo.data[at + c] = display(linear(photo.data[at + c] ?? 0) * left);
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

/** The mean light of a square on the finished picture. x and y are places on the card. */
function lightAt({ data, width }: Raster, x: number, y: number, size = 8): number {
  const k = width / CARD.width;
  let [sum, count] = [0, 0];
  for (let v = Math.round((y - size / 2) * k); v < (y + size / 2) * k; v += 1) {
    for (let u = Math.round((x - size / 2) * k); u < (x + size / 2) * k; u += 1) {
      const at = (v * width + u) * 3;
      sum += (data[at] ?? 0) + (data[at + 1] ?? 0) + (data[at + 2] ?? 0);
      count += 3;
    }
  }
  return sum / count;
}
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
      shadow(330, 420, 200, { less: 0.45, soft: 40 }),
      shadow(380, 500, 80, { less: 0.7, soft: 16 }),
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
