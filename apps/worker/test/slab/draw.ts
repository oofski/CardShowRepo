// Draws photos of made-up slabs with bare pixels: our decoder refuses SVG, and machines have other fonts.
import type { Corners, Point } from '@app/domain';
import { type Raster, warp } from '@app/slab';
import bwipjs from 'bwip-js/node';
import sharp from 'sharp';

/** colour is 0xRRGGBB. An outline has only its line filled. */
export interface Shape {
  x: number;
  y: number;
  width: number;
  height: number;
  colour: number;
  radius?: number;
  opacity?: number;
  outline?: number;
}

export function draw(
  { data, width: across, height: down }: Raster,
  shapes: readonly Shape[],
): void {
  for (const {
    x: left,
    y: top,
    width,
    height,
    colour,
    radius = 0,
    opacity = 1,
    outline,
  } of shapes) {
    for (let y = Math.max(0, top); y < Math.min(down, top + height); y += 1) {
      for (let x = Math.max(0, left); x < Math.min(across, left + width); x += 1) {
        const qx = Math.abs(x + 0.5 - left - width / 2) - width / 2 + radius;
        const qy = Math.abs(y + 0.5 - top - height / 2) - height / 2 + radius;
        const beyond = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
        const depth = radius - beyond;
        if (depth < 0 || (outline !== undefined && depth > outline)) continue;
        for (let channel = 0; channel < 3; channel += 1) {
          const at = (y * across + x) * 3 + channel;
          const old = data[at] ?? 0;
          data[at] = old + (((colour >> (16 - 8 * channel)) & 255) - old) * opacity;
        }
      }
    }
  }
}

export const plain = (width: number, height: number, colour: number): Raster => {
  const data = new Uint8Array(width * height * 3);
  for (let at = 0; at < data.length; at += 1) data[at] = (colour >> (16 - 8 * (at % 3))) & 255;
  return { data, width, height, channels: 3 };
};

/** A code with the white space around it that every reader needs. */
export function code({
  type,
  text,
  x,
  y,
  module = 5,
}: {
  type: 'qrcode' | 'code128';
  text: string;
  x: number;
  y: number;
  module?: number;
}): Shape[] {
  const [raw] = bwipjs.raw({ bcid: type, text });
  if (raw === undefined) throw new Error('No code');
  const dark: Shape[] = [];
  const add = (column: number, row: number, width: number, height: number) =>
    dark.push({
      x: x + (4 + column) * module,
      y: y + (4 + row) * module,
      width: width * module,
      height: height * module,
      colour: 0x101010,
    });
  let [columns, rows] = [0, 16];
  if ('pixs' in raw) {
    [columns, rows] = [raw.pixx, raw.pixy];
    for (const [index, isDark] of raw.pixs.entries()) {
      if (isDark) add(index % columns, Math.floor(index / columns), 1, 1);
    }
  } else {
    for (const [index, width] of raw.sbs.entries()) {
      if (index % 2 === 0) add(columns, 0, width, rows);
      columns += width;
    }
  }
  const [width, height] = [(columns + 8) * module, (rows + 8) * module];
  return [{ x, y, width, height, colour: 0xffffff }, ...dark];
}

/** Print that is not to be read, only sharp: strokes of letters. */
export const print = (left: number, top: number, letters: number, ink = 0x141414): Shape[] =>
  Array.from({ length: letters }, (_, index) => {
    const x = left + index * 26;
    return [
      { x, y: top, width: 5, height: 32, colour: ink },
      { x, y: top + (index % 3) * 13, width: 17, height: 5, colour: ink },
      { x: x + 12, y: top, width: 5, height: 32, colour: ink },
    ];
  }).flat();

/** 810 x 1340 pixels: a clear rim, a label, and a card. Real cases are 81 x 134 mm. */
export const SLAB = { width: 810, height: 1340 };
export const slab = (x: number, y: number, onLabel: Shape[] = []): Shape[] => [
  { x, y, ...SLAB, radius: 30, colour: 0xffffff, opacity: 0.12 },
  { x, y, ...SLAB, radius: 30, colour: 0xffffff, opacity: 0.8, outline: 4 },
  { x: x + 70, y: y + 60, width: 670, height: 200, colour: 0xfafaf6 },
  { x: x + 88, y: y + 395, width: 635, height: 889, radius: 25, colour: 0x284a9c },
  ...onLabel.map((shape) => ({ ...shape, x: x + 70 + shape.x, y: y + 60 + shape.y })),
];
export const cornersAt = (x: number, y: number): Corners => [
  [x, y],
  [x + SLAB.width, y],
  [x + SLAB.width, y + SLAB.height],
  [x, y + SLAB.height],
];

/** 900 x 1260 pixels: a card without a case, with a white edge and a picture. Real ones are 63.5 x 88.9 mm. */
export const CARD = { width: 900, height: 1260 };
export const rawCard = (x: number, y: number, isOnItsSide = false): Shape[] => {
  const [width, height] = isOnItsSide ? [CARD.height, CARD.width] : [CARD.width, CARD.height];
  return [
    { x, y, width, height, colour: 0xf4f3ee },
    { x: x + 45, y: y + 45, width: width - 90, height: height - 90, colour: 0x284a9c },
    ...print(200, 300, 14, 0xf0d020).map((shape) => ({ ...shape, x: x + shape.x, y: y + shape.y })),
  ];
};

/**
 * The same scene from a hand that does not hold the phone level: turned on the table, and tilted forwards and to the
 * side, in degrees. Gives the photo, and where these corners are in it.
 */
export function tilt(
  scene: Raster,
  corners: Corners,
  { turn = 0, forward = 0, side = 0 },
): { photo: Raster; corners: Corners } {
  const { width, height } = scene;
  const focal = 1.05 * Math.max(width, height);
  const [a, b, c] = [turn, forward, side].map((degrees) => (degrees * Math.PI) / 180) as [
    number,
    number,
    number,
  ];
  // The table is seen by a camera that is as far away as its lens is long, so the middle keeps its size.
  const right = [Math.cos(a) * Math.cos(c), Math.sin(a), Math.cos(a) * Math.sin(c)] as const;
  const down = [-Math.sin(a), Math.cos(a) * Math.cos(b), Math.sin(b)] as const;
  const project = ([x, y]: Point): Point => {
    const [u, v] = [x - width / 2, y - height / 2];
    const away = 1 + (right[2] * u + down[2] * v) / focal;
    return [
      width / 2 + (right[0] * u + down[0] * v) / away,
      height / 2 + (right[1] * u + down[1] * v) / away,
    ];
  };
  /** Which point of the table is at this point of the photo? */
  const back = ([x, y]: Point): Point => {
    const [p, q] = [(x - width / 2) / focal, (y - height / 2) / focal];
    const [e, f] = [right[0] - p * right[2], down[0] - p * down[2]];
    const [g, h] = [right[1] - q * right[2], down[1] - q * down[2]];
    const det = e * h - f * g;
    const [s, t] = [p * focal, q * focal];
    return [width / 2 + (h * s - f * t) / det, height / 2 + (e * t - g * s) / det];
  };
  const [m, n, o, r] = corners;
  const from: Corners = [back([0, 0]), back([width, 0]), back([width, height]), back([0, height])];
  return {
    photo: warp(scene, from, width, height),
    corners: [project(m), project(n), project(o), project(r)],
  };
}

/** The label of a PSA slab with this number in its QR code. */
export const psaLabel = (certNumber: string): Shape[] => [
  ...print(20, 25, 14),
  ...print(20, 80, 14),
  ...print(20, 135, 14),
  ...code({ type: 'qrcode', text: `https://www.psacard.com/cert/${certNumber}`, x: 450, y: 5 }),
];

/** Grain as a camera adds it. */
export function addGrain({ data }: Raster, strength: number): void {
  let seed = 1;
  const next = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
  for (let at = 0; at < data.length; at += 1) {
    const grain = (next() + next() + next() - 1.5) * strength;
    data[at] = Math.max(0, Math.min(255, (data[at] ?? 0) + grain));
  }
}

/** On a brown table, a little soft and grainy like every photo. */
export async function photograph(
  shapes: readonly Shape[],
  { table = 0x5a4632, grain = 6, width = 1_500, height = 2_000 } = {},
): Promise<Raster> {
  const scene = plain(width, height, table);
  draw(scene, shapes);
  const { data, ...raw } = scene;
  const photo = {
    ...raw,
    data: new Uint8Array(await sharp(data, { raw }).blur(1).raw().toBuffer()),
  };
  if (grain > 0) addGrain(photo, grain);
  return photo;
}

export const toJpeg = ({ data, ...raw }: Raster): Promise<Buffer> =>
  sharp(data, { raw }).jpeg({ quality: 90 }).toBuffer();
