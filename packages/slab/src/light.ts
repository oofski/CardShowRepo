/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Corners } from '@app/domain';

import type { Raster } from './geometry.ts';
import type { Shape } from './shape.ts';
import { BURNT, findSpots, type Grid, readGrid } from './spots.ts';

/**
 * What the light of a photo has done to a card, and what is taken back. All of it is one rule for the value of a pixel,
 * wherever it is on the card, so nothing that is on the card can go.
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
const lightOf = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
/** From 0 to 1 between two values, without a corner. */
function ramp(from: number, to: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** The deepest black of a good photo. */
const BLACK = 0.007;
const MOST_VEIL = 0.06;
/** The white of a card in a good picture, and how far light may be added to reach it. */
const WHITE = 0.8;
const MOST_GAIN = 1.45;
/** The share by which one colour may change at most. */
const MOST_BALANCE = 0.08;

/** Looks how the light was. Lamps that shine back, noise and thin print do not count. */
export function readLight(plate: Raster, grid: Grid = readGrid(plate)): Light {
  const cells = usable(grid);
  const light = cells.map(([r, g, b]) => lightOf(r, g, b)).sort((a, b) => a - b);
  const least = cells.map((cell) => Math.min(...cell)).sort((a, b) => a - b);
  const black = at(light, 0.01);
  // The darkest places of a card are print in black or in a deep colour. Only black that has become grey shows a veil.
  const darkest = cells.filter(([r, g, b]) => lightOf(r, g, b) <= at(light, 0.02));
  const grey = at(
    darkest.map((cell) => Math.min(...cell) / Math.max(...cell, 1e-6)).sort((a, b) => a - b),
    0.5,
  );
  // A strong colour without anything of its opposite says that there is none, too.
  const veil =
    Math.min(MOST_VEIL, 0.9 * Math.max(0, Math.min(black, at(least, 0.1)) - BLACK)) *
    (1 - ramp(0.09, 0.2, black)) *
    ramp(0.2, 0.6, grey);
  const white = at(light, 0.99);
  // A card without anything white is as dark as it looks.
  const gain =
    1 +
    (Math.max(1, Math.min(MOST_GAIN, WHITE / Math.max(0.01, white - veil))) - 1) *
      ramp(0.04, 0.16, white);
  return { veil, gain, balance: lampColour(cells, veil), white: Math.max(0, white - veil) * gain };
}

/** How the light of a photo is. Without the corners only isDark is known. */
export interface LightCheck {
  /** Too dark, and what we can give back is not enough for a good picture. */
  isDark: boolean;
  /** lightened: taken back, and it worked. left: it is there and stays. */
  shadow: 'none' | 'lightened' | 'left';
}

/** Looks at the light of a photo, before anybody has saved it. corners: where the card is. */
export function checkLight(
  photo: Raster,
  _corners: Corners | undefined,
  _shape: Shape,
): LightCheck {
  const { colour, columns, rows } = readGrid(photo);
  const light = Array.from({ length: columns * rows }, (_, cell) => {
    const [r, g, b] = [colour[cell * 3]!, colour[cell * 3 + 1]!, colour[cell * 3 + 2]!];
    return lightOf(LINEAR[Math.round(r)]!, LINEAR[Math.round(g)]!, LINEAR[Math.round(b)]!);
  });
  const isDark =
    at(
      light.sort((a, b) => a - b),
      0.99,
    ) < 0.12;
  return { isDark, shadow: 'none' };
}

const at = (sorted: readonly number[], share: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;

/** The cells in linear light, without those that a light covers and the glow around them. */
function usable(grid: Grid): (readonly [number, number, number])[] {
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
  const linear = (value: number) => LINEAR[Math.round(value)]!;
  return Array.from(covered, (isCovered, cell) => ({ isCovered, cell })).flatMap(
    ({ isCovered, cell }) => {
      // The outermost cells can hold a line of the table.
      const [x, y] = [cell % columns, Math.floor(cell / columns)];
      const isRim = x < 2 || y < 2 || x >= columns - 2 || y >= rows - 2;
      return isCovered === 1 || isRim
        ? []
        : [
            [
              linear(colour[cell * 3]!),
              linear(colour[cell * 3 + 1]!),
              linear(colour[cell * 3 + 2]!),
            ] as const,
          ];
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
  const even = lightOf(Math.exp(-red), 1, Math.exp(-blue));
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

/** Gives every pixel its light back, by its value alone. */
export function evenLight(plate: Raster, { veil, gain, balance, white }: Light): Raster {
  const { data, width, height, channels } = plate;
  const out = new Uint8Array(data.length);
  // Up to a little more than the white of the card light is only given, and from there on less and less. So the glow of a
  // lamp does not grow, and nothing becomes white that was not.
  const knee = Math.max(0.66, Math.min(0.88, 1.12 * white));
  const glaring = (GLARING - veil) * gain;
  const most = (1 - veil) * gain;
  const steep = (glaring - knee) / (GLARING - knee);
  const [red, green, blue] = balance;
  for (let at = 0; at < data.length; at += 3) {
    const r = LINEAR[data[at]!]!;
    const g = LINEAR[data[at + 1]!]!;
    const b = LINEAR[data[at + 2]!]!;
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
    if (top > knee && steep > 1) {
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
