import type { Corners } from '@app/domain';
import {
  checkLight,
  evenLight,
  findSpots,
  isBurnt,
  readGrid,
  readLight,
  type Raster,
  straighten,
} from '@app/slab';
import { describe, expect, it } from 'vitest';

import { addGrain, draw, plain, print, type Shape } from './draw.ts';

const PLATE = { width: 1_120, height: 1_568 };
const [WHITE, BLACK] = [0xf0efeb, 0x161616];
const fill = (inset: number, colour: number): Shape => ({
  x: inset,
  y: inset,
  width: PLATE.width - 2 * inset,
  height: PLATE.height - 2 * inset,
  colour,
});
const box = (x: number, y: number, width: number, height: number, colour: number): Shape => ({
  x,
  y,
  width,
  height,
  colour,
});

/** A straight card with these things on it, with the grain of a camera. */
function card(ground: number, shapes: readonly Shape[] = []): Raster {
  const plate = plain(PLATE.width, PLATE.height, ground);
  draw(plate, shapes);
  addGrain(plate, 5);
  return plate;
}
/** White paper, a picture of some colours, a black field and a grey one, and small print. */
const usual = () =>
  card(WHITE, [
    fill(60, 0x284a9c),
    box(60, 60, 1_000, 260, 0xb01e2c),
    box(200, 400, 500, 500, BLACK),
    box(760, 400, 240, 500, 0x8c8c8c),
    ...print(120, 150, 20, WHITE),
  ]);

const linear = (v: number) => (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
const display = (v: number) =>
  Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
/** The same card behind plastic, in weak light and under a lamp with a colour of its own. */
function photographed(plate: Raster, { veil = 0, light = 1, lamp = [1, 1, 1] }): Raster {
  const tables = lamp.map((colour) =>
    Array.from({ length: 256 }, (_, v) => display((linear(v) * colour * light + veil) as number)),
  );
  const data = plate.data.map((v, at) => tables[at % 3]?.[v] ?? 0);
  return { ...plate, data };
}
const even = (plate: Raster) => evenLight(plate, readLight(plate));

/** The mean colour of a place. */
function colourOf({ data, width }: Raster, x: number, y: number, size = 24): number[] {
  const sums = [0, 0, 0];
  for (let v = y; v < y + size; v += 1) {
    for (let u = x; u < x + size; u += 1) {
      for (const c of [0, 1, 2]) sums[c] = (sums[c] ?? 0) + (data[(v * width + u) * 3 + c] ?? 0);
    }
  }
  return sums.map((sum) => sum / size ** 2);
}
const spread = (colour: readonly number[]) => Math.max(...colour) - Math.min(...colour);
/** The angle of a colour, in degrees. */
function hueOf([r = 0, g = 0, b = 0]: readonly number[]): number {
  return (Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180) / Math.PI;
}

/** A lamp that shines back: burnt out in the middle, with a glow around it. */
function shineOn(plate: Raster, atX: number, atY: number, size: number): Raster {
  for (let y = 0; y < plate.height; y += 1) {
    for (let x = 0; x < plate.width; x += 1) {
      const away = Math.hypot(x - atX, y - atY) / size;
      const glow = away < 1 ? 255 : 230 * Math.exp(-(away - 1) * 2.2);
      if (glow < 2) continue;
      for (const c of [0, 1, 2]) {
        const at = (y * plate.width + x) * 3 + c;
        plate.data[at] = Math.min(255, (plate.data[at] ?? 0) + glow);
      }
    }
  }
  return plate;
}

describe('the light of a card', () => {
  it('leaves a good photo nearly as it is', () => {
    const before = usual();
    const after = even(before);
    let most = 0;
    for (const [x, y] of [
      [20, 700],
      [100, 1_000],
      [100, 260],
      [400, 600],
      [860, 600],
    ] as const) {
      const [a, b] = [colourOf(before, x, y), colourOf(after, x, y)];
      most = Math.max(most, ...a.map((value, c) => Math.abs(value - (b[c] ?? 0))));
    }
    expect(most).toBeLessThan(5);
  });

  it('takes off the grey of a sleeve, and white is nearly white again', () => {
    const hazy = photographed(usual(), { veil: 0.05, light: 0.6 });
    expect(colourOf(hazy, 400, 600)[1]).toBeGreaterThan(60);
    const after = even(hazy);
    expect(Math.max(...colourOf(after, 400, 600))).toBeLessThan(40);
    expect(Math.min(...colourOf(after, 20, 700))).toBeGreaterThan(210);
    // The same amount for all colours: blue is blue again, and black has no colour.
    expect(spread(colourOf(after, 400, 600))).toBeLessThan(6);
    const [blue, was] = [colourOf(after, 100, 1_000), colourOf(hazy, 100, 1_000)];
    expect(spread(blue)).toBeGreaterThan(spread(was) + 20);
  });

  it('never makes a black card grey, a white one blue, or a gold or red one neutral', () => {
    const black = even(card(0x1a1a1c, print(200, 300, 25, 0xd8d8d8)));
    expect(Math.max(...colourOf(black, 500, 900))).toBeLessThan(32);
    const white = even(card(0xf2f0ea, print(200, 300, 25)));
    const [r = 0, , b = 0] = colourOf(white, 500, 900);
    expect(b - r).toBeLessThanOrEqual(0);
    for (const colour of [0xc9a227, 0xc01425, 0xe8dcc0]) {
      for (const how of [{}, { veil: 0.04, light: 0.7 }, { light: 0.5 }]) {
        const before = photographed(card(colour, [box(300, 300, 300, 300, BLACK)]), how);
        const [was, is] = [colourOf(before, 800, 1_100), colourOf(even(before), 800, 1_100)];
        expect(Math.abs(hueOf(is) - hueOf(was))).toBeLessThan(3);
        expect(spread(is)).toBeGreaterThan(spread(was) - 4);
      }
    }
  });

  it('corrects the colour of a lamp only when the greys of the card show it', () => {
    const warm = { lamp: [1, 0.96, 0.9] };
    const greys = photographed(usual(), warm);
    const [before, after] = [colourOf(greys, 20, 700), colourOf(even(greys), 20, 700)];
    expect(spread(after)).toBeLessThan(0.7 * spread(before));
    expect((after[0] ?? 0) - (after[2] ?? 0)).toBeGreaterThan(0); // never further than neutral
    // Old paper is yellow, and nothing on it is grey.
    const old = card(0xeee2c8, [box(200, 400, 700, 500, 0x1c1a18), fill(300, 0x9c3a2a)]);
    expect(readLight(old).balance).toEqual([1, 1, 1]);
  });

  it('burns nothing out that was not, and keeps what is burnt out white', () => {
    const plate = photographed(usual(), { light: 0.55, veil: 0.03, lamp: [1, 0.97, 0.93] });
    const light = readLight(plate);
    expect(light.gain).toBeGreaterThan(1.2);
    const ramp: Raster = { data: new Uint8Array(256 * 3), width: 256, height: 1, channels: 3 };
    for (let v = 0; v < 256; v += 1) ramp.data.fill(v, v * 3, v * 3 + 3);
    const { data } = evenLight(ramp, light);
    expect([...data.subarray(255 * 3)]).toEqual([255, 255, 255]);
    for (let v = 1; v < 256; v += 1) {
      expect(data[v * 3]).toBeGreaterThanOrEqual(data[v * 3 - 3] ?? 0); // no step back
    }
    expect(Math.max(...data.subarray(0, 250 * 3))).toBeLessThan(255);
  });

  it('does not let a lamp grow: neither what is burnt out nor what looks white', () => {
    const count = ({ data }: Raster, isIt: (r: number, g: number, b: number) => boolean) => {
      let sum = 0;
      for (let at = 0; at < data.length; at += 3) {
        if (isIt(data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0)) sum += 1;
      }
      return sum;
    };
    const isWhite = (r: number, g: number, b: number) => Math.min(r, g, b) >= 245;
    for (const how of [
      { veil: 0.045, light: 0.5 },
      { light: 0.6, lamp: [1, 0.97, 0.9] },
      { veil: 0.02, light: 0.8 },
    ]) {
      const plate = shineOn(photographed(usual(), how), 400, 700, 90);
      const light = readLight(plate);
      expect(light.gain).toBeGreaterThan(1.05);
      const after = evenLight(plate, light);
      expect(count(plate, isBurnt)).toBeGreaterThan(20_000);
      expect(count(after, isBurnt)).toBeLessThanOrEqual(count(plate, isBurnt));
      expect(count(after, isWhite)).toBeLessThan(1.06 * count(plate, isWhite));
    }
  });

  it('is the same for the same value, wherever it is on the card', () => {
    const plate = photographed(usual(), { veil: 0.04, light: 0.7 });
    const after = even(plate);
    const seen = new Map<string, string>();
    for (let at = 0; at < plate.data.length; at += 3) {
      const from = plate.data.subarray(at, at + 3).join();
      const to = after.data.subarray(at, at + 3).join();
      expect(seen.get(from) ?? to).toBe(to);
      seen.set(from, to);
    }
  });

  it('shows scratches, dents and print lines at least as well as before', () => {
    // On each ground of the card a dark line and a light one, as thin as real ones.
    const grounds = [
      [20, 500],
      [90, 960],
      [420, 520],
      [800, 520],
      [90, 200],
    ] as const;
    const lines = (by: number) => (plate: Raster) => {
      for (const [x, y] of grounds) {
        for (let v = y; v < y + 200; v += 1) {
          for (const [dx, sign] of [
            [0, 1],
            [14, -1],
          ] as const) {
            for (let u = x + dx; u < x + dx + 3; u += 1) {
              for (const c of [0, 1, 2]) {
                const at = (v * plate.width + u) * 3 + c;
                plate.data[at] = Math.max(0, Math.min(255, (plate.data[at] ?? 0) + sign * by));
              }
            }
          }
        }
      }
      return plate;
    };
    /** How much a line differs from its ground. */
    const contrast = (plate: Raster, x: number, y: number): number[] => {
      const mean = (left: number, width: number) => {
        let sum = 0;
        for (let v = y; v < y + 200; v += 1)
          for (let u = left; u < left + width; u += 1)
            for (const c of [0, 1, 2]) sum += (plate.data[(v * plate.width + u) * 3 + c] ?? 0) / 3;
        return sum / 200 / width;
      };
      const ground = mean(x + 5, 7);
      return [mean(x, 3) - ground, ground - mean(x + 14, 3)];
    };
    for (const how of [{}, { veil: 0.05, light: 0.6 }, { light: 0.75 }, { veil: 0.03 }]) {
      for (const by of [6, 12]) {
        const plate = lines(by)(photographed(usual(), how));
        const after = even(plate);
        for (const [x, y] of grounds) {
          const [was, is] = [contrast(plate, x, y), contrast(after, x, y)];
          const less = was.map((value, index) => value - (is[index] ?? 0));
          expect(Math.max(...less), `${JSON.stringify(how)} ${by} at ${x}`).toBeLessThan(0.5);
        }
      }
    }
  });
});

describe('a photo that is too dark', () => {
  const isDark = (photo: Raster) => checkLight(photo, undefined, 'card').isDark;
  /** A card that lies on a table of this colour. */
  const onTable = (plate: Raster, colour: number): Raster => {
    const photo = plain(PLATE.width + 200, PLATE.height + 200, colour);
    for (let y = 0; y < plate.height; y += 1) {
      const row = plate.data.subarray(y * plate.width * 3, (y + 1) * plate.width * 3);
      photo.data.set(row, ((y + 100) * photo.width + 100) * 3);
    }
    return photo;
  };

  const cornersOf = (at: number): Corners => [
    [at, at],
    [at + PLATE.width, at],
    [at + PLATE.width, at + PLATE.height],
    [at, at + PLATE.height],
  ];

  it('is one without anything light on it, and not one of a black card', () => {
    const wood = 0x96_69_44;
    const dark = (plate: Raster) => photographed(plate, { light: 0.08 });
    expect(isDark(dark(onTable(usual(), wood)))).toBe(true);
    expect(isDark(onTable(usual(), wood))).toBe(false);
    expect(isDark(photographed(onTable(usual(), wood), { light: 0.4 }))).toBe(false);
    expect(isDark(onTable(card(0x1a1a1c), wood))).toBe(false);
  });

  it('gets its light back: white is white again at a half and at a quarter of the light', () => {
    for (const light of [0.5, 0.25]) {
      const after = even(photographed(usual(), { light }));
      expect(Math.min(...colourOf(after, 20, 700)), `${light}`).toBeGreaterThan(222);
      expect(Math.max(...colourOf(after, 400, 600)), `${light}`).toBeLessThan(40);
      expect(hueOf(colourOf(after, 100, 1_000))).toBeCloseTo(
        hueOf(colourOf(usual(), 100, 1_000)),
        -1,
      );
    }
  });

  it('gets no more than its grain allows, and nothing when it could be a black card', () => {
    const gains = [0.1, 0.05, 0.03, 0.015].map(
      (light) => readLight(photographed(usual(), { light })).gain,
    );
    expect(Math.max(...gains)).toBeLessThanOrEqual(5.5);
    expect(gains).toEqual([...gains].sort((a, b) => b - a));
    expect(gains[3]).toBeLessThan(1.05);
    // Black with a little white print, in good light and next to a white table.
    const black = card(0x1a1a1c, print(200, 300, 25, 0xd8d8d8));
    expect(readLight(black).gain).toBeLessThan(1.46);
    const grey = card(0x4a4a4c);
    const photo = onTable(grey, 0xe4e2dc);
    const at = 100;
    const corners = cornersOf(at);
    expect(readLight(straighten(photo, corners, 'card')).gain).toBeLessThan(1.46);
  });

  it('is said to be too dark at an eighth of the light, and not at a quarter', () => {
    const wood = 0x96_69_44;
    for (const plate of [usual(), card(0xc9a227, [box(300, 300, 300, 300, BLACK)])]) {
      const at = (light: number) =>
        checkLight(photographed(onTable(plate, wood), { light }), cornersOf(100), 'card').isDark;
      expect([1, 0.5, 0.25, 0.1].map(at)).toEqual([false, false, false, true]);
    }
    // Black in good light is not dark: there is something light next to it.
    const black = card(0x1a1a1c);
    expect(checkLight(onTable(black, wood), cornersOf(100), 'card').isDark).toBe(false);
    // With nothing light anywhere nobody can know. Then it is said, and nobody is stopped by it.
    expect(checkLight(onTable(black, 0x202124), cornersOf(100), 'card').isDark).toBe(true);
  });

  it('knows an old card by its white print: its brown paper and a yellow field are no white', () => {
    const old = card(0xe2cf9e, [fill(60, 0xe6c03c), box(860, 110, 90, 130, 0xf4f2ec)]);
    const table = 0x96_69_44;
    const at = (light: number) => {
      const photo = photographed(onTable(old, table), { light });
      return {
        isDark: checkLight(photo, cornersOf(100), 'card').isDark,
        paper: colourOf(even(photographed(old, { light })), 20, 700),
      };
    };
    const quarter = at(0.25);
    for (const [c, value] of quarter.paper.entries()) {
      expect(Math.abs(value - ([0xe2, 0xcf, 0x9e][c] ?? 0))).toBeLessThan(16);
    }
    expect(quarter.isDark).toBe(false);
    expect(at(0.125).isDark).toBe(true);
  });

  it('is said to be dark whenever the finished picture would be', () => {
    // One orange thing on a black card says little about the light, so it does not get much of it.
    const ball = { ...box(400, 600, 260, 260, 0xe07820), radius: 130 };
    const black = card(0x17171a, [ball]);
    expect(readLight(photographed(black, { light: 0.5 })).gain).toBeLessThan(2.1);
    const photo = photographed(onTable(black, 0x202124), { light: 0.2 });
    expect(checkLight(photo, cornersOf(100), 'card').isDark).toBe(true);
  });

  it('keeps its colours: in the dark no lamp is guessed from the greys', () => {
    const cream = card(0xeee6d6, [
      fill(60, 0xe8cf3a),
      box(60, 900, 1_000, 600, 0x2a6a34),
      box(200, 300, 500, 400, 0x8a8478),
      ...print(120, 150, 20, WHITE),
    ]);
    expect(readLight(photographed(cream, { light: 0.25 })).balance).toEqual([1, 1, 1]);
  });

  it('is not one of a dark thing in good light: a black box on a dark table, or slate alone', () => {
    const slate = 0x4a_5a_6a;
    const boxOnIt = card(0x17181c, [box(300, 300, 500, 160, 0xa82828)]);
    expect(isDark(onTable(boxOnIt, slate))).toBe(false);
    expect(isDark(card(slate))).toBe(false);
    expect(isDark(photographed(onTable(boxOnIt, slate), { light: 0.3 }))).toBe(true);
  });
});

describe('a light that covers a part of the card', () => {
  it('is found with its place, on a card of colours and on a white one', () => {
    for (const plate of [usual(), card(0xe6e4de), card(BLACK)]) {
      expect(findSpots(readGrid(plate))).toEqual([]);
      const spots = findSpots(readGrid(shineOn(shineOn(plate, 560, 800, 70), 200, 1_250, 35)));
      expect(spots).toHaveLength(2);
      expect(spots[0]?.x).toBeCloseTo(0.5, 1);
      expect(spots[0]?.y).toBeCloseTo(0.51, 1);
      expect(spots[1]?.x).toBeCloseTo(0.18, 1);
    }
  });

  it('is not white print, a white border or a photo that is too bright', () => {
    const burnt = [
      fill(60, 0x284a9c),
      box(300, 500, 300, 60, 0xffffff),
      box(300, 700, 90, 90, 0xffffff),
    ];
    expect(findSpots(readGrid(card(0xffffff, burnt)))).toEqual([]);
    expect(findSpots(readGrid(card(0x284a9c, burnt)))).toEqual([]);
    expect(findSpots(readGrid(card(0xfdfdfc)))).toEqual([]);
  });

  it('does not decide about the rest of the card', () => {
    const hazy = photographed(usual(), { veil: 0.05, light: 0.6 });
    const without = readLight(hazy);
    const withLamp = readLight(shineOn({ ...hazy, data: hazy.data.slice() }, 560, 1_200, 60));
    expect(withLamp.gain).toBeCloseTo(without.gain, 1);
    expect(withLamp.veil).toBeCloseTo(without.veil, 2);
  });
});
