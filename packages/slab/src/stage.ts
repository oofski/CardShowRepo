/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Corners, Cut, StudioSettings } from '@app/domain';

import { type Around, type Plate, project, type Raster, rectangleToCorners } from './geometry.ts';
import { evenLight, readLight } from './light.ts';
import { lookAround } from './find-edge.ts';
import { placeOnStage, plateSize, type Shape, STAGE } from './shape.ts';
import { warp } from './warp.ts';

// The picture that buyers see. The worker makes it, and the phone shows the same one before the photo is sent.
// `scale` makes all of it smaller, for the screen of a phone.

/** A card is cut out by a hair further inside than its edge, so that no line of the table is left. 0.1 mm. */
const HAIR = 2;

/**
 * Cuts a slab or a card out of the photo and makes it straight. around: what a larger copy of the same photo shows, when
 * this one is small.
 */
export function straighten(
  photo: Raster,
  corners: Corners,
  shape: Shape,
  scale = 1,
  around: Around = lookAround(photo, corners, shape),
): Plate {
  const { width, height } = plateSize(corners, photo, shape);
  const hair = shape === 'card' ? HAIR : 0;
  const matrix = rectangleToCorners(width, height, corners);
  const at = (x: number, y: number) => project(matrix, x, y);
  const inner: Corners = [
    at(hair, hair),
    at(width - hair, hair),
    at(width - hair, height - hair),
    at(hair, height - hair),
  ];
  const plate = warp(photo, inner, Math.round(width * scale), Math.round(height * scale));
  return { ...plate, around };
}

/** A finished picture, and where the slab or the card is in it. */
export interface Staged extends Raster {
  cut: Cut;
}

/** The whole picture, from the straight plate: even light, the stage and the shadow. */
export const present = (plate: Plate, settings: StudioSettings, shape: Shape, scale = 1): Staged =>
  compose(evenLight(plate, readLight(plate)), settings, shape, scale);

/** The outer 2 pixels (0.14 mm of clear plastic) are given up. They hold a mix of slab and table. */
export const INSET = 2;
const shadowColour = [0x0a, 0x0d, 0x12] as const;

/** A shadow, in pixels of the stage. The blur is as in CSS, so its sigma is half of it. */
interface Shadow {
  right: number;
  down: number;
  blur: number;
  /** How dark it is, 0 to 1. */
  dark: number;
}
/** Close to the edge, around the foot, and the wide one of a soft light above. A card is thin and lies closer. */
const SHADOWS: Record<Shape, readonly Shadow[]> = {
  slab: [
    { right: 0, down: 3, blur: 8, dark: 0.2 },
    { right: 0, down: 14, blur: 34, dark: 0.13 },
    { right: 0, down: 40, blur: 90, dark: 0.13 },
  ],
  card: [
    { right: 0, down: 2, blur: 5, dark: 0.2 },
    { right: 0, down: 9, blur: 22, dark: 0.12 },
    { right: 0, down: 28, blur: 70, dark: 0.12 },
  ],
};
const GROUNDS = { white: [255, 255, 255], studio: [0xf5, 0xf6, 0xf8] } as const;
/** The radius of the corners: what is tried, and what is taken when no arc lies on an edge. Usual cards have sharp ones. */
const RADII = {
  slab: { from: 20, to: 100, unknown: 52, least: 0.6 },
  // Only cards of games are round, with 3 mm. The shadow of a sharp corner can look like a faint arc.
  card: { from: 40, to: 64, unknown: 7, least: 0.85 },
} satisfies Record<Shape, object>;

/** A plate, in pixels of the stage. */
interface Outline {
  width: number;
  height: number;
  radius: number;
}

const share = (part: number, whole: number) => Math.round((part / whole) * 1e5) / 1e5;
/** What one sees of a plate, which stands in the middle of the stage: all of it but the outer pixels that are given up. */
export function cutOf(plate: Outline, shape: Shape): Cut {
  const { left, top } = placeOnStage(plate);
  const [width, height] = [plate.width - 2 * INSET, plate.height - 2 * INSET];
  return {
    shape,
    left: share(left + INSET, STAGE.width),
    top: share(top + INSET, STAGE.height),
    width: share(width, STAGE.width),
    height: share(height, STAGE.height),
    aspect: share(width, height),
    radius: share(plate.radius - INSET, width),
  };
}

/** Distance from a plate pixel to the outline, negative inside. */
function outline(x: number, y: number, { width, height, radius }: Outline): number {
  const r = radius - INSET;
  const qx = Math.abs(x + 0.5 - width / 2) - width / 2 + INSET + r;
  const qy = Math.abs(y + 0.5 - height / 2) - height / 2 + INSET + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

/** Cases of different graders have different corners. Looks which arc lies on an edge, in all four corners at once. */
export function cornerRadius(plate: Raster, shape: Shape, scale = 1): number {
  const { data, channels } = plate;
  const [width, height] = [plate.width / scale, plate.height / scale];
  const { from, to, unknown, least } = RADII[shape]; // of a slab rather too round than a corner of the table in the picture
  let best = { radius: unknown, share: least };
  const at = (v: number, most: number) => Math.max(0, Math.min(most - 1, Math.round(v)));
  /** The largest change of a colour over 4 pixels, straight across the arc. */
  const jump = (u: number, v: number, dx: number, dy: number) => {
    const [x, y] = [u * scale, v * scale];
    const p = (at(y + 2 * dy, plate.height) * plate.width + at(x + 2 * dx, plate.width)) * channels;
    const q = (at(y - 2 * dy, plate.height) * plate.width + at(x - 2 * dx, plate.width)) * channels;
    return Math.max(
      Math.abs(data[p]! - data[q]!),
      Math.abs(data[p + 1]! - data[q + 1]!),
      Math.abs(data[p + 2]! - data[q + 2]!),
    );
  };
  for (let radius = from; radius <= to; radius += 2) {
    let hits = 0;
    let count = 0;
    for (let angle = 15; angle <= 75; angle += 2.5)
      for (const [sx, sy] of [
        [1, 1],
        [-1, 1],
        [1, -1],
        [-1, -1],
      ] as const) {
        const dx = sx * Math.cos((angle * Math.PI) / 180);
        const dy = sy * Math.sin((angle * Math.PI) / 180);
        const x = (sx > 0 ? width - radius : radius) + dx * radius;
        const y = (sy > 0 ? height - radius : radius) + dy * radius;
        const here = Math.max(
          jump(x, y, dx, dy),
          jump(x + dx, y + dy, dx, dy),
          jump(x - dx, y - dy, dx, dy),
        );
        // On the edge itself nothing further out is as strong.
        const outside = Math.max(
          jump(x + 5 * dx, y + 5 * dy, dx, dy),
          jump(x + 8 * dx, y + 8 * dy, dx, dy),
        );
        count++;
        if (here >= 8 && here > 1.6 * outside) hits++;
      }
    if (hits / count >= best.share) best = { radius, share: hits / count };
  }
  return best.radius;
}

/** Blurs rows of `width` values by three moving means, which is nearly a bell curve. */
function blur(
  values: Float32Array<ArrayBuffer>,
  width: number,
  height: number,
  sigma: number,
): Float32Array {
  const reach = Math.max(1, Math.round(Math.sqrt((12 * sigma * sigma) / 3 + 1) / 2 - 0.5));
  let from = values;
  let to = new Float32Array(values.length);
  const pass = (count: number, length: number, next: number, line: number) => {
    for (let row = 0; row < count; row += 1) {
      const start = row * line;
      const at = (k: number) => from[start + Math.max(0, Math.min(length - 1, k)) * next]!;
      let sum = 0;
      for (let k = -reach; k <= reach; k += 1) sum += at(k);
      for (let k = 0; k < length; k += 1) {
        to[start + k * next] = sum / (2 * reach + 1);
        sum += at(k + reach + 1) - at(k - reach);
      }
    }
    [from, to] = [to, from === values ? new Float32Array(values.length) : from];
  };
  for (let round = 0; round < 3; round += 1) {
    pass(height, width, 1, width);
    pass(width, height, width, 1);
  }
  return from;
}

/** How much light is left at each place of the stage, 0 to 1. A shadow has no detail, so it is made four times smaller. */
function shade(plate: Outline, shape: Shape, strength: number, scale: number) {
  const k = 4;
  const [width, height] = [
    Math.ceil((STAGE.width * scale) / k),
    Math.ceil((STAGE.height * scale) / k),
  ];
  const { left, top } = placeOnStage(plate);
  const light = new Float32Array(width * height).fill(1);
  for (const { right, down, blur: soft, dark } of SHADOWS[shape]) {
    const cover = new Float32Array(width * height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const [u, v] = [((x + 0.5) * k) / scale, ((y + 0.5) * k) / scale];
        const away = outline(u - 0.5 - left - right, v - 0.5 - top - down, plate);
        cover[y * width + x] = Math.max(0, Math.min(1, 0.5 - (away * scale) / k));
      }
    }
    const blurred = blur(cover, width, height, (soft / 2 / k) * scale);
    for (let i = 0; i < light.length; i += 1) light[i]! *= 1 - dark * strength * blurred[i]!;
  }
  return (x: number, y: number): number => {
    const u = Math.max(0, Math.min(width - 1.001, (x + 0.5) / k - 0.5));
    const v = Math.max(0, Math.min(height - 1.001, (y + 0.5) / k - 0.5));
    const [ix, iy] = [Math.floor(u), Math.floor(v)];
    const [fx, fy] = [u - ix, v - iy];
    const i = iy * width + ix;
    return (
      (light[i]! * (1 - fx) + light[i + 1]! * fx) * (1 - fy) +
      (light[i + width]! * (1 - fx) + light[i + width + 1]! * fx) * fy
    );
  };
}

/** Puts the straight plate on the stage. The result is RGB, 1440 x 2200 at the scale 1. */
export function compose(
  plate: Raster,
  { backdrop, shadowIntensity, bevelHighlight }: StudioSettings,
  shape: Shape = 'slab',
  scale = 1,
): Staged {
  const { data, channels } = plate;
  const radius = cornerRadius(plate, shape, scale);
  const [across, down] = [plate.width, plate.height];
  const size: Outline = { width: across / scale, height: down / scale, radius };
  const [width, height] = [Math.round(STAGE.width * scale), Math.round(STAGE.height * scale)];
  const ground = GROUNDS[backdrop === 'white' ? 'white' : 'studio'];
  const lit = shade(size, shape, shadowIntensity, scale);
  const out = new Uint8Array(width * height * 3);
  const { left, top } = placeOnStage(size);
  const place = { left: Math.round(left * scale), top: Math.round(top * scale) };
  const rim = Math.max(radius, 8) * scale;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 3;
      const [u, v] = [x - place.left, y - place.top];
      const isOn = u >= 0 && v >= 0 && u < across && v < down;
      const nearEdge = u < rim || v < rim || u >= across - rim || v >= down - rim;
      // In pixels of this picture, because the edge is one of them wide at each scale.
      const away = !isOn
        ? 1
        : nearEdge
          ? scale * outline((u + 0.5) / scale - 0.5, (v + 0.5) / scale - 0.5, size)
          : -rim;
      const alpha = Math.max(0, Math.min(1, 0.5 - away));
      if (alpha < 1) {
        const light = lit(x, y);
        for (let c = 0; c < 3; c += 1) {
          out[o + c] = ground[c]! * light + shadowColour[c]! * (1 - light) + 0.5;
        }
      }
      if (alpha === 0) continue;
      const i = (v * across + u) * channels;
      // Colour of the table in the outermost pixels of clear plastic goes, their brightness stays.
      const keep = shape === 'card' ? 1 : Math.max(0, Math.min(1, (-away / scale - 1) / 4));
      const grey = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
      const light =
        bevelHighlight && shape === 'slab'
          ? 0.35 * Math.max(0, 1 - Math.abs(away / scale + 1.5))
          : 0;
      for (let c = 0; c < 3; c += 1) {
        let value = grey + (data[i + c]! - grey) * keep;
        value += (255 - value) * light;
        out[o + c] = Math.round(value * alpha + out[o + c]! * (1 - alpha));
      }
    }
  }
  return { data: out, width, height, channels: 3, cut: cutOf(size, shape) };
}
