/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Corners } from '@app/domain';

import type { Around, Plate, Raster } from './geometry.ts';
import { lightBeside, lookAround } from './find-edge.ts';
import { readShadow, shadeAt, type ShadeMap, type Shadow } from './shadow.ts';
import type { Shape } from './shape.ts';
import { BURNT, findSpots, type Grid, readGrid } from './spots.ts';

/**
 * What the light of a photo has done to a card, and what is taken back. It is one rule for the value of a pixel, and a
 * smooth map of the light where a shadow lay. Nothing depends on what a pixel shows, so nothing on the card can go.
 */
export interface Light {
  /** The grey that a sleeve or a flash lays over everything. The same amount for all colours, 0 to 1. */
  veil: number;
  /** How many times as much light it gets, so that white is nearly white. */
  gain: number;
  /** For red, green and blue: the colour of the lamp, where the picture itself shows what is neutral. */
  balance: readonly [number, number, number];
  /** How light its lightest places are now, 0 to 1. What is lighter than that is a lamp that shines back. */
  white: number;
  /** The light that a shadow has taken, where it can be given back. */
  shade?: ShadeMap;
}

const LINEAR = Float32Array.from({ length: 256 }, (_, v) =>
  v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4,
);
/** The way back, in so many steps. */
const STEPS = 8_192;
const DISPLAY = Uint8Array.from({ length: STEPS + 1 }, (_, step) => {
  const v = step / STEPS;
  return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
});
const greyOf = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
/** From 0 to 1 between two values, without a corner. */
function ramp(from: number, to: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** The deepest black of a good photo. */
const BLACK = 0.007;
const MOST_VEIL = 0.06;
/** The white of a card in a good picture. */
const WHITE = 0.8;
/** So far light is added when the lightest place could be a colour or a grey, too. */
const SAFE_GAIN = 1.45;
/** And so far when the photo itself is dark. More would show its grain. */
const MOST_GAIN = 5.5;
const BLACK_GAIN = 2;
/** The share by which one colour may change at most. */
const MOST_BALANCE = 0.08;
/** With less light than this share of a good photo the grain and the blur stay, whatever we give back. */
const TOO_DARK = 0.17;
/** And below this the lightest place of a finished picture is still dark. */
const STILL_DARK = 0.3;
/** Below this nothing in a photo is light: no table, no paper and no hand. */
const NOTHING_LIGHT = 0.08;
/** From here on what lies next to a black card says that the light was good. White paper in the dark does not reach it. */
const LIGHT_BESIDE = 0.12;

/**
 * The lightest places of a card. On 79 cards in good light, also on black ones, they gave back 0.38 and more: there is
 * always some white, a name or a border. When they give back less, the photo is dark, and not the card.
 */
interface Top {
  light: number;
  /** What the lightest hundredth of the card reaches. A sheen on foil is less of it. */
  usual: number;
  /** 0 to 1: white or grey, and not only a few letters on something dark. Then it has to look white. */
  isPaper: number;
  /** 0 to 1: more than a few letters of anything. */
  isLarge: number;
  /** Most of the card is nearly black next to it. */
  isOnBlack: boolean;
}
function topOf(cells: readonly (readonly [number, number, number])[]): Top {
  const lights = cells.map(([r, g, b]) => greyOf(r, g, b)).sort((a, b) => a - b);
  const light = at(lights, 0.998);
  const near = cells.filter(([r, g, b]) => greyOf(r, g, b) > 0.75 * light);
  const greys = near
    .map((cell) => Math.min(...cell) / Math.max(...cell, 1e-6))
    .sort((a, b) => a - b);
  const all = Math.max(1, cells.length);
  const isLarge = ramp(0.005, 0.025, near.length / all);
  // Old paper is brown, and a field can be yellow. On a card that is light like that a little white print is enough.
  const white = greys.filter((grey) => grey > 0.7).length / all;
  const lighter = lights.filter((value) => value > 0.4 * light).length / all;
  const isPaper = Math.max(
    ramp(0.3, 0.55, at(greys, 0.5)) * isLarge,
    ramp(0.002, 0.005, white) * ramp(0.15, 0.4, lighter),
  );
  const isOnBlack = at(lights, 0.5) < 0.12 * light;
  return { light, usual: at(lights, 0.99), isPaper, isLarge, isOnBlack };
}

/** How many times as much light it needs. around: how light it is next to the card, where that is known. */
function gainFor({ light, usual, isPaper, isLarge, isOnBlack }: Top, around = 0): number {
  const safe =
    1 +
    (Math.max(1, Math.min(SAFE_GAIN, WHITE / Math.max(0.01, usual))) - 1) * ramp(0.04, 0.16, usual);
  // Of a colour only the darkest one that a card can have at its lightest place is sure, and of a few letters less.
  const least = 0.3 + 0.15 * isLarge;
  const wanted = (isPaper * WHITE + (1 - isPaper) * least) / Math.max(0.01, light);
  // What is light next to it says that the light was good, and the card is dark.
  const most = Math.min(
    // Black shows its grain first, and one thing of a colour on it says little.
    isOnBlack && isPaper < 0.5 ? BLACK_GAIN : MOST_GAIN,
    0.85 / Math.max(0.01, around),
  );
  return Math.max(safe, 1 + (Math.min(most, wanted) - 1) * ramp(0.025, 0.06, light));
}

/** Looks how the light was. Lamps that shine back, noise and thin print do not count. */
export function readLight(plate: Plate, grid: Grid = readGrid(plate)): Light {
  const { around } = plate;
  const shadow = around === undefined ? undefined : shadowOf(around);
  const shade = shadow?.state === 'lightened' ? shadow.map : undefined;
  const beside = around === undefined ? 0 : lightBeside(around);
  const found = usable(grid, shade);
  const top = topOf(found);
  const most = gainFor(top, beside);
  // In the dark the veil and the greys are darker, too.
  const scale = Math.max(1, most / SAFE_GAIN);
  const cells = found.map(([r, g, b]) => [r * scale, g * scale, b * scale] as const);
  const light = cells.map(([r, g, b]) => greyOf(r, g, b)).sort((a, b) => a - b);
  const least = cells.map((cell) => Math.min(...cell)).sort((a, b) => a - b);
  const black = at(light, 0.01);
  // The darkest places of a card are print in black or in a deep colour. Only black that has become grey shows a veil.
  const darkest = cells.filter(([r, g, b]) => greyOf(r, g, b) <= at(light, 0.02));
  const grey = at(
    darkest.map((cell) => Math.min(...cell) / Math.max(...cell, 1e-6)).sort((a, b) => a - b),
    0.5,
  );
  // A strong colour without anything of its opposite says that there is none, too.
  const veil =
    Math.min(MOST_VEIL, 0.9 * Math.max(0, Math.min(black, at(least, 0.1)) - BLACK)) *
    (1 - ramp(0.09, 0.2, black)) *
    ramp(0.2, 0.6, grey);
  const less = (white: number) => Math.max(0, white - veil / scale);
  const gain = gainFor({ ...top, light: less(top.light), usual: less(top.usual) }, beside);
  const much = ramp(SAFE_GAIN, 1.7, gain);
  const white = less(top.usual) + (less(top.light) - less(top.usual)) * much;
  // In the dark the greys have too much grain to show the colour of a lamp, and cream would become grey.
  const [red, green, blue] = lampColour(cells, veil).map((colour) => 1 + (colour - 1) * (1 - much));
  return {
    veil: veil / scale,
    gain,
    balance: [red!, green!, blue!],
    white: white * gain,
    ...(shade === undefined ? {} : { shade }),
  };
}

/** The app asks about a photo and makes the picture of it, too. So the shadow is looked for once. */
const shadows = new WeakMap<Around, Shadow>();
function shadowOf(around: Around): Shadow {
  const known = shadows.get(around) ?? readShadow(around);
  shadows.set(around, known);
  return known;
}

/** How the light of a photo is. Without the corners only isDark is known. */
export interface LightCheck {
  /** Too dark, and what we can give back is not enough for a good picture. */
  isDark: boolean;
  /** lightened: taken back, and it worked. left: it is there and stays. */
  shadow: 'none' | 'lightened' | 'left';
}

/** Looks at the light of a photo before anybody has saved it. corners: where the card is, in pixels of this photo. */
export function checkLight(photo: Raster, corners: Corners | undefined, shape: Shape): LightCheck {
  if (corners !== undefined) return lightOf(lookAround(photo, corners, shape));
  const { colour, columns, rows } = readGrid(photo);
  const light = Array.from({ length: columns * rows }, (_, cell) => {
    const [r, g, b] = [colour[cell * 3]!, colour[cell * 3 + 1]!, colour[cell * 3 + 2]!];
    return greyOf(LINEAR[Math.round(r)]!, LINEAR[Math.round(g)]!, LINEAR[Math.round(b)]!);
  });
  light.sort((a, b) => a - b);
  return { isDark: at(light, 0.99) < NOTHING_LIGHT, shadow: 'none' };
}

/** The same, for a card that has been looked at. It says what present() does with it. */
export function lightOf(around: Around): LightCheck {
  const shadow = shadowOf(around);
  const top = topOf(
    usable(readGrid(cardOf(around)), shadow.state === 'lightened' ? shadow.map : undefined),
  );
  // How much light there was, as a share of a good photo. Paper gives back more of it than a colour.
  const share = top.light / (0.8 * top.isPaper + 0.52 * (1 - top.isPaper));
  // Black in good light looks the same. But then what lies next to it is much lighter.
  const beside = lightBeside(around);
  const canBeBlack = top.isPaper < 0.5 || beside > 2.5 * top.light || top.light < 0.03;
  const isBlack = canBeBlack && beside > LIGHT_BESIDE;
  const isDark = share < TOO_DARK || top.light * gainFor(top, beside) < STILL_DARK;
  return { isDark: isDark && !isBlack, shadow: shadow.state };
}

/** The card alone, as a small picture. */
function cardOf({ cells, across, down, margin }: Around): Raster {
  const data = new Uint8Array(across * down * 3);
  for (let y = 0; y < down; y += 1) {
    for (let x = 0; x < across; x += 1) {
      const from = ((y + margin) * (across + 2 * margin) + x + margin) * 3;
      const to = (y * across + x) * 3;
      for (let c = 0; c < 3; c += 1) {
        data[to + c] = DISPLAY[Math.round(Math.max(0, cells[from + c]!) * STEPS)]!;
      }
    }
  }
  return { data, width: across, height: down, channels: 3 };
}

const at = (sorted: readonly number[], share: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;

/** The cells in linear light, without those that a light covers and the glow around them. */
function usable(grid: Grid, shade?: ShadeMap): (readonly [number, number, number])[] {
  const { columns, rows, colour } = grid;
  const covered = new Uint8Array(columns * rows);
  for (const { cells } of findSpots(grid)) {
    for (const cell of cells) {
      const [x, y] = [cell % columns, Math.floor(cell / columns)];
      for (let v = Math.max(0, y - 7); v <= Math.min(rows - 1, y + 7); v += 1) {
        covered.fill(1, v * columns + Math.max(0, x - 7), v * columns + Math.min(columns, x + 8));
      }
    }
  }
  const linear = (cell: number, c: number) => {
    const value = LINEAR[Math.round(colour[cell * 3 + c]!)]!;
    if (shade === undefined) return value;
    const [x, y] = [cell % columns, Math.floor(cell / columns)];
    return value * shadeAt(shade, (x + 0.5) / columns, (y + 0.5) / rows, c);
  };
  return Array.from(covered, (isCovered, cell) => ({ isCovered, cell })).flatMap(
    ({ isCovered, cell }) => {
      // The outermost cells can hold a line of the table.
      const [x, y] = [cell % columns, Math.floor(cell / columns)];
      const isRim = x < 2 || y < 2 || x >= columns - 2 || y >= rows - 2;
      return isCovered === 1 || isRim
        ? []
        : [[linear(cell, 0), linear(cell, 1), linear(cell, 2)] as const];
    },
  );
}

/**
 * The colour of the lamp. Only greys can show it, and only when the light and the dark ones say the same: old paper is
 * yellow, but its greys and its black are not, and gold is no grey at all.
 */
function lampColour(
  cells: readonly (readonly [number, number, number])[],
  veil: number,
): readonly [number, number, number] {
  const none = [1, 1, 1] as const;
  const bands = [
    { from: 0.05, to: 0.3 },
    { from: 0.3, to: 0.95 },
  ].map(({ from, to }) => {
    const tints: (readonly [number, number])[] = [];
    for (const [r, g, b] of cells) {
      const [most, least] = [Math.max(r, g, b) - veil, Math.min(r, g, b) - veil];
      if (most < from || most >= to || least < 0.62 * most) continue;
      tints.push([Math.log((r - veil) / (g - veil)), Math.log((b - veil) / (g - veil))]);
    }
    if (tints.length < 0.02 * cells.length) return undefined;
    const middle = (index: 0 | 1) =>
      tints.map((tint) => tint[index]).sort((a, b) => a - b)[tints.length >> 1]!;
    return [middle(0), middle(1)] as const;
  });
  const [dark, light] = bands;
  if (dark === undefined || light === undefined) return none;
  const common = (index: 0 | 1) =>
    dark[index] * light[index] <= 0
      ? 0
      : Math.sign(dark[index]) * Math.min(Math.abs(dark[index]), Math.abs(light[index]));
  const [red, blue] = [common(0), common(1)];
  // As light as before: what one colour loses the others get.
  const even = greyOf(Math.exp(-red), 1, Math.exp(-blue));
  const limit = (value: number) =>
    Math.max(1 - MOST_BALANCE, Math.min(1 + MOST_BALANCE, 1 + 0.9 * (value - 1)));
  return [limit(Math.exp(-red) / even), limit(1 / even), limit(Math.exp(-blue) / even)];
}

/** What was not burnt out does not become so, also when the colour of a lamp is taken back. */
const shown = (light: number, before: number): number =>
  Math.min(
    before < BURNT ? BURNT - 1 : 255,
    DISPLAY[Math.max(0, Math.min(STEPS, Math.round(light * STEPS)))]!,
  );

/** From this value on everything stays as light as it was. */
const GLARING = LINEAR[BURNT - 1]!;

/** Gives every pixel its light back: by its value, and by the light that a shadow has taken from its place. */
export function evenLight(plate: Raster, { veil, gain, balance, white, shade }: Light): Raster {
  const { data, width, height, channels } = plate;
  const out = new Uint8Array(data.length);
  // Up to a little more than the white of the card light is only given, and from there on less and less. So the glow of a
  // lamp does not grow, and nothing becomes white that was not.
  // With much light given it bends earlier and more, because there more of a glow would become white.
  const much = ramp(SAFE_GAIN, 1.7, gain);
  const knee = Math.max(0.66, Math.min(0.88, (1.12 - 0.12 * much) * white));
  const glaring = (GLARING - veil) * gain;
  const most = (1 - veil) * gain;
  const straight = (glaring - knee) / (GLARING - knee);
  const steep = straight + (1 - straight) * much;
  const [red, green, blue] = balance;
  const row = shade === undefined ? undefined : new Float32Array(width * 3);
  for (let at = 0; at < data.length; at += 3) {
    let r = LINEAR[data[at]!]!;
    let g = LINEAR[data[at + 1]!]!;
    let b = LINEAR[data[at + 2]!]!;
    if (shade !== undefined && row !== undefined) {
      const x = at % row.length;
      if (x === 0) shadeRow(shade, at / row.length / height, 1 / height, row);
      r *= row[x]!;
      g *= row[x + 1]!;
      b *= row[x + 2]!;
    }
    const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const strongest = Math.max(r, g, b);
    // The veil goes: the same amount of each colour, and never more than nearly all of the weakest one. So a deep red
    // stays the same red. What is as dark as the veil keeps its faint colour instead of a stronger one.
    let left = light;
    let colour = 1;
    if (veil > 0) {
      left = light - Math.min(veil, 0.9 * Math.min(r, g, b));
      const same = left / Math.max(light, 1e-6);
      const t = Math.max(0, Math.min(1, (light - veil) / veil));
      colour = same + (1 - same) * t * t * (3 - 2 * t);
    }
    // What is burnt out stays white, whatever the lamp was like.
    const share = strongest < 0.75 ? 1 : Math.max(0, (1 - strongest) / 0.25);
    let x = (left + (r - light) * colour) * (1 + (red - 1) * share) * gain;
    let y = (left + (g - light) * colour) * (1 + (green - 1) * share) * gain;
    let z = (left + (b - light) * colour) * (1 + (blue - 1) * share) * gain;
    const top = Math.max(x, y, z);
    if (top > knee && straight > 1) {
      const t = Math.min(1, (top - knee) / (glaring - knee));
      const above = Math.max(0, Math.min(1, (top - glaring) / (most - glaring)));
      const scale =
        (knee + ((GLARING - knee) * steep * t) / (1 + (steep - 1) * t) + (1 - GLARING) * above) /
        top;
      x *= scale;
      y *= scale;
      z *= scale;
    }
    out[at] = shown(x, data[at]!);
    out[at + 1] = shown(y, data[at + 1]!);
    out[at + 2] = shown(z, data[at + 2]!);
  }
  return { data: out, width, height, channels };
}

/** The map of a shadow for one row of the picture. */
function shadeRow(shade: ShadeMap, top: number, size: number, row: Float32Array): void {
  const width = row.length / 3;
  for (let x = 0; x < width; x += 1) {
    for (let c = 0; c < 3; c += 1) {
      row[x * 3 + c] = shadeAt(shade, (x + 0.5) / width, top + size / 2, c);
    }
  }
}
