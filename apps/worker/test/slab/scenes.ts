// Draws cards as people really photograph them: in a sleeve, in a toploader, in the hand, on a plain table or a full desk.
import type { Corners } from '@app/domain';
import { project, type Raster, rectangleToCorners } from '@app/slab';
import sharp from 'sharp';

import { addGrain, plain, tilt } from './draw.ts';

type Colour = readonly [number, number, number];
/** Gives the colour of a place and how much it covers, 0 to 1. */
type Paint = (x: number, y: number) => readonly [colour: Colour, cover: number] | undefined;

const rgb = (colour: number): Colour => [(colour >> 16) & 255, (colour >> 8) & 255, colour & 255];
/** The same numbers for the same seed, 0 to 1. */
export function dice(seed: number): () => number {
  let state = (seed * 7_919 + 104_729) % 2_147_483_647;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
function paint(on: Raster, { x: left, y: top, width, height }: Box, what: Paint): void {
  const { data, width: across, height: down } = on;
  const [right, bottom] = [Math.min(across, left + width), Math.min(down, top + height)];
  for (let y = Math.max(0, Math.floor(top)); y < bottom; y += 1) {
    for (let x = Math.max(0, Math.floor(left)); x < right; x += 1) {
      const painted = what(x, y);
      if (painted === undefined) continue;
      const [colour, cover] = painted;
      for (let c = 0; c < 3; c += 1) {
        const at = (y * across + x) * 3 + c;
        const old = data[at] ?? 0;
        data[at] = Math.max(0, Math.min(255, old + ((colour[c] ?? 0) - old) * cover));
      }
    }
  }
}
/** How far a place is outside a rectangle with round corners. Negative inside. */
function outside({ x, y, width, height }: Box, radius: number, u: number, v: number): number {
  const qx = Math.abs(u + 0.5 - x - width / 2) - width / 2 + radius;
  const qy = Math.abs(v + 0.5 - y - height / 2) - height / 2 + radius;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}
const grown = ({ x, y, width, height }: Box, by: number): Box => ({
  x: x - by,
  y: y - by,
  width: width + 2 * by,
  height: height + 2 * by,
});

/** What the card lies on, or is held in front of. */
export type Ground = 'white' | 'black' | 'grey' | 'green' | 'wood' | 'desk' | 'dark desk';
const PLAIN = { white: 0xe6e5e1, black: 0x202124, grey: 0x7c7e84, green: 0x1e6042 };

function lay(scene: Raster, ground: Ground, next: () => number): void {
  const all = { x: 0, y: 0, width: scene.width, height: scene.height };
  if (ground === 'wood') {
    const [bend, wide] = [200 + 300 * next(), 15 + 15 * next()];
    paint(scene, all, (x, y) => {
      const grain = Math.sin(y / wide + 3 * Math.sin(x / bend)) + 0.5 * Math.sin(y / 5.3 + x / 90);
      const light = 1 + 0.07 * grain;
      return [[150 * light, 105 * light, 68 * light], 1];
    });
    return;
  }
  if (ground !== 'desk' && ground !== 'dark desk') return;
  // Papers, a keyboard, cables, a box: rectangles at every angle, some with print on them.
  const isDark = ground === 'dark desk';
  for (let thing = 0; thing < 16; thing += 1) {
    const [x, y] = [next() * scene.width, next() * scene.height];
    const [width, height] = [150 + 700 * next(), 60 + 500 * next()];
    const turn = next() * Math.PI;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const light = isDark && next() < 0.65 ? 12 + 45 * next() : 60 + 180 * next();
    const colour: Colour = [
      light * (0.8 + 0.3 * next()),
      light * (0.8 + 0.3 * next()),
      light * (0.8 + 0.3 * next()),
    ];
    const [hasPrint, wide] = [next() < 0.5, 8 + 20 * next()];
    const reach = Math.hypot(width, height) / 2;
    paint(scene, grown({ x, y, width: 1, height: 1 }, reach), (u, v) => {
      const [a, b] = [(u - x) * cos + (v - y) * sin, (v - y) * cos - (u - x) * sin];
      if (Math.abs(a) > width / 2 || Math.abs(b) > height / 2) return undefined;
      const isInk = hasPrint && Math.abs(b) < height * 0.3 && Math.floor(a / wide) % 2 === 0;
      return [isInk ? [colour[0] * 0.45, colour[1] * 0.45, colour[2] * 0.45] : colour, 1];
    });
  }
}

export interface Card {
  /** 0xRRGGBB of the border. Without one the picture goes to the edge. */
  border?: number;
  /** Its width as a share of the width of the card. 0.045 is usual. */
  wide?: number;
  /** Whether the print is mostly dark, mostly light or of strong colours. */
  look?: 'dark' | 'light' | 'colours';
  /** A foil card shines in the colours of a rainbow, which move when it is tilted: from 0 to 1. */
  rainbow?: number;
  /** Real print, for trying things out. Never in a test. */
  print?: Raster;
}

/** A made-up card: a picture of shapes, a frame, a name plate and print. */
function drawCard(scene: Raster, at: Box, card: Card, next: () => number): void {
  const { border, wide = 0.045, look = 'colours', rainbow, print } = card;
  if (print !== undefined) {
    paint(scene, at, (x, y) => {
      const u = Math.min(print.width - 1, Math.floor(((x - at.x) * print.width) / at.width));
      const v = Math.min(print.height - 1, Math.floor(((y - at.y) * print.height) / at.height));
      const from = (v * print.width + u) * 3;
      const { data } = print;
      return [[data[from] ?? 0, data[from + 1] ?? 0, data[from + 2] ?? 0], 1];
    });
    return;
  }
  const shade = (): Colour => {
    if (look === 'dark') {
      const grey = 45 + 65 * next();
      return next() < 0.3 ? [150 + 60 * next(), 20, 45] : [grey, grey * 0.93, grey * 0.95];
    }
    if (look === 'light') {
      const grey = 185 + 55 * next();
      return next() < 0.25 ? [90, 85, 88] : [grey, grey * 0.98, grey * 0.95];
    }
    return [40 + 200 * next(), 40 + 190 * next(), 40 + 200 * next()];
  };
  const inset = border === undefined ? 0 : wide * at.width;
  const picture = grown(at, -inset);
  const [first, second] = [shade(), shade()];
  if (border !== undefined) paint(scene, at, () => [rgb(border), 1]);
  // Two fields that meet along a line at an angle, and a figure in front of them.
  const lean = next() * 1.2 - 0.6;
  const middle = at.x + at.width * (0.3 + 0.4 * next());
  paint(scene, picture, (x, y) => {
    const light = 0.85 + (0.3 * (y - at.y)) / at.height;
    const [r, g, b] = x - middle > lean * (y - at.y - at.height / 2) ? first : second;
    return [[r * light, g * light, b * light], 1];
  });
  for (let part = 0; part < 7; part += 1) {
    const colour = shade();
    const width = at.width * (0.1 + 0.25 * next());
    const height = at.height * (0.08 + 0.3 * next());
    const x = at.x + at.width * (0.12 + 0.75 * next()) - width / 2;
    const y = at.y + at.height * (0.15 + 0.65 * next()) - height / 2;
    paint(scene, { x, y, width, height }, (u, v) => {
      const away = ((u - x) / width - 0.5) ** 2 + ((v - y) / height - 0.5) ** 2;
      return away < 0.25 && u > picture.x && u < picture.x + picture.width
        ? [colour, 1]
        : undefined;
    });
  }
  if (rainbow !== undefined) {
    paint(scene, picture, (x, y) => {
      const turn = 2 * Math.PI * ((x + 0.6 * y) / 700 + rainbow);
      const colour = [0, 1, 2].map((c) => 150 + 105 * Math.sin(turn + (c * 2 * Math.PI) / 3));
      const [r = 0, g = 0, b = 0] = colour;
      return [[r, g, b], 0.28];
    });
  }
  // A frame in the print, and a plate with the name.
  if (next() < 0.5) {
    const [frame, colour] = [grown(picture, -at.width * (0.03 + 0.05 * next())), shade()];
    paint(scene, frame, (x, y) => (outside(frame, 0, x, y) > -5 ? [colour, 1] : undefined));
  }
  const plate = { ...picture, y: at.y + at.height * 0.84, height: at.height * 0.07 };
  const [ground, ink] = next() < 0.5 ? [shade(), rgb(0x141414)] : [rgb(0x1a1a1a), rgb(0xe8e8e8)];
  paint(scene, plate, (x, y) => {
    const [u, v] = [x - plate.x, y - plate.y];
    const isInk =
      u > plate.width * 0.15 && u < plate.width * 0.8 && v > 20 && v < 55 && (u / 9) % 3 < 1.2;
    return [isInk ? ink : ground, 1];
  });
}

/** Clear plastic: all that is behind it shows, a little paler, and its edges are thin lines of light. */
function drawPlastic(
  scene: Raster,
  at: Box,
  radius: number,
  haze: number,
  next: () => number,
): void {
  const [shine, thick] = [0.25 + 0.4 * next(), 3 + 2 * next()];
  paint(scene, at, (x, y) => {
    const depth = -outside(at, radius, x, y);
    if (depth < 0) return undefined;
    if (depth > thick) return [[255, 255, 255], haze];
    const glint = 0.75 + 0.25 * Math.sin(x / 37 + y / 53);
    return depth > thick - 1.5 ? [[20, 20, 28], 0.35] : [[205, 210, 235], shine * glint];
  });
}

/** 14.2 pixels are 1 mm, as in draw.ts. */
const MM = 900 / 63.5;
const SIZE = { width: 1_500, height: 2_000 };

export interface Scene {
  ground: Ground;
  card?: Card;
  /** From the inside to the outside. */
  cases?: readonly ('sleeve' | 'toploader')[];
  /** Fingers that hold it, over the edge of the case and behind it. */
  hasFingers?: boolean;
  turn?: number;
  forward?: number;
  side?: number;
  light?: number;
  seed?: number;
  grain?: number;
}

/** The photo, and where the card itself is on it. */
export async function photographScene({
  ground,
  card = {},
  cases = [],
  hasFingers = false,
  turn = 0,
  forward = 0,
  side = 0,
  light = 1,
  seed = 1,
  grain = 5,
}: Scene): Promise<{ photo: Raster; corners: Corners }> {
  const next = dice(seed);
  const plainGround = ground in PLAIN ? PLAIN[ground as keyof typeof PLAIN] : 0x2a2a2c;
  const scene = plain(SIZE.width, SIZE.height, ground === 'desk' ? 0x8a8680 : plainGround);
  lay(scene, ground, next);
  const [width, height] = [63.5 * MM, 88.9 * MM];
  const at: Box = { x: (SIZE.width - width) / 2, y: (SIZE.height - height) / 2, width, height };
  const skin = (x: number, y: number, long: number, wide: number, cover: number) => {
    const finger = { x, y, width: wide, height: long };
    paint(scene, finger, (u, v) => {
      const depth = -outside(finger, wide / 2 - 1, u, v);
      if (depth < 0) return undefined;
      const round = 0.7 + 0.3 * Math.min(1, depth / 45);
      return [[222 * round, 150 * round, 132 * round], cover];
    });
  };
  if (hasFingers) skin(at.x + width * 0.3, at.y + height + 25, 900, 190, 1);
  if (cases.length === 0 && ground !== 'desk' && ground !== 'dark desk') {
    // A card that lies on a table has a small shadow at one side.
    const shadow = { ...at, x: at.x + 4, y: at.y + 6 };
    const wide = grown(shadow, 9);
    paint(scene, wide, (x, y) => {
      const far = outside(shadow, 2, x, y);
      return far > 9 ? undefined : [[0, 0, 0], 0.35 * Math.min(1, (9 - far) / 12)];
    });
  }
  // The card slides in its case, so the case is never quite in the middle.
  const slide = (room: number) => (next() - 0.5) * room;
  const sleeve = { x: 0, y: 0, width: 66.7 * MM, height: 92.1 * MM };
  sleeve.x = at.x - (sleeve.width - width) / 2 + slide(2.6 * MM);
  sleeve.y = at.y - (sleeve.height - height) / 2 + slide(2.4 * MM);
  const loader = { x: 0, y: 0, width: 76.2 * MM, height: 101.6 * MM };
  loader.x = at.x - (loader.width - width) / 2 + slide(3 * MM);
  loader.y = at.y - (loader.height - height) / 2 + slide(3 * MM);
  const haze = 0.03 + 0.06 * next();
  // The far side of the plastic is under the card, and the near side over it.
  drawCard(scene, at, card, next);
  if (cases.includes('sleeve')) drawPlastic(scene, sleeve, 4, haze, next);
  if (cases.includes('toploader')) {
    drawPlastic(scene, loader, 4 * MM, haze, next);
    drawPlastic(scene, { ...grown(loader, -3.4 * MM), height: loader.height - 4 * MM }, 8, 0, next);
  }
  if (hasFingers) {
    skin(at.x - 190, at.y - 420, 420, 170, 1);
    skin(at.x + width + 22, at.y + height * 0.5, 700, 160, 1);
  }
  if (light !== 1) scene.data = scene.data.map((value) => value * light);
  const [right, bottom] = [at.x + width, at.y + height];
  const flat: Corners = [
    [at.x, at.y],
    [right, at.y],
    [right, bottom],
    [at.x, bottom],
  ];
  const seen = tilt(scene, flat, { turn, forward, side });
  const { data, ...raw } = seen.photo;
  const soft = await sharp(data, { raw }).blur(0.9).raw().toBuffer();
  const photo: Raster = { ...raw, data: new Uint8Array(soft) };
  addGrain(photo, grain);
  // As it comes from a phone.
  const jpeg = await sharp(photo.data, { raw }).jpeg({ quality: 88 }).toBuffer();
  photo.data = new Uint8Array(await sharp(jpeg).raw().toBuffer());
  return { photo, corners: seen.corners };
}

/**
 * The light of the phone, or a lamp, that shines back from the card: burnt out in the middle, with a glow around it. x
 * and y are shares of the card, and size is the radius in pixels.
 */
export function shine(photo: Raster, corners: Corners, x: number, y: number, size: number): Raster {
  const [atX, atY] = project(rectangleToCorners(1, 1, corners), x, y);
  const data = new Uint8Array(photo.data);
  for (let v = 0; v < photo.height; v += 1) {
    for (let u = 0; u < photo.width; u += 1) {
      const [dx, dy] = [u - atX, v - atY];
      const far = (Math.hypot(dx, dy) * (1 + 0.12 * Math.sin(5 * Math.atan2(dy, dx)))) / size;
      const glow = far < 1 ? 400 : 230 * Math.exp(-(far - 1) * 1.6) + 25 * Math.exp(1 - far);
      if (glow < 1) continue;
      for (const [c, tint] of [1, 0.98, 0.92].entries()) {
        const at = (v * photo.width + u) * 3 + c;
        data[at] = Math.min(255, (data[at] ?? 0) + glow * tint);
      }
    }
  }
  return { ...photo, data };
}

/**
 * Something else over a place of the card: a weaker lamp that burns nothing out, a pale sheen (`much` below 1), or a
 * finger, whose edge is hard. `colour` is 0xRRGGBB.
 */
export function cover(
  photo: Raster,
  corners: Corners,
  [x, y]: readonly [number, number],
  { size, colour, much = 1, isHard = false }: Cover,
): Raster {
  const [atX, atY] = project(rectangleToCorners(1, 1, corners), x, y);
  const data = new Uint8Array(photo.data);
  for (let v = 0; v < photo.height; v += 1) {
    for (let u = 0; u < photo.width; u += 1) {
      const far = Math.hypot(u - atX, v - atY) / size;
      const share = far < 1 ? much : isHard ? 0 : much * Math.exp(-(far - 1) * 1.6);
      if (share < 0.01) continue;
      for (const [c, value] of rgb(colour).entries()) {
        const at = (v * photo.width + u) * 3 + c;
        data[at] = (data[at] ?? 0) * (1 - share) + value * share;
      }
    }
  }
  return { ...photo, data };
}
export interface Cover {
  /** The radius in pixels. */
  size: number;
  colour: number;
  much?: number;
  isHard?: boolean;
}

/** How far the worst of four corners is away, in pixels. Infinity when nothing was found. */
export const farthest = (found: Corners | undefined, right: Corners): number =>
  found === undefined
    ? Infinity
    : Math.max(
        ...found.map(([x, y], i) => Math.hypot(x - (right[i]?.[0] ?? 0), y - (right[i]?.[1] ?? 0))),
      );
