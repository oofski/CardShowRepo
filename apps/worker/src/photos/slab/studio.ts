/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { StudioSettings } from '@app/domain';
import { placeOnStage, type Raster, type Shape, STAGE } from '@app/slab';
import sharp from 'sharp';

/** The outer 2 pixels (0.14 mm of clear plastic) are given up. They hold a mix of slab and table. */
const inset = 2;
const shadowColour = [0x0a, 0x0d, 0x12] as const;
/** Offsets and blur of the two shadows. A card is as thin as paper, so its shadows are close to it. */
const SHADOWS = {
  slab: { contact: [0, 6, 14], key: [12, 22, 38] },
  card: { contact: [0, 3, 8], key: [7, 13, 26] },
} as const satisfies Record<Shape, object>;
/** The radius of the corners: what is tried, and what is taken when no arc lies on an edge. Usual cards have sharp ones. */
const RADII = {
  slab: { from: 20, to: 100, unknown: 52, least: 0.6 },
  // Only cards of games are round, with 3 mm. The shadow of a sharp corner can look like a faint arc.
  card: { from: 40, to: 64, unknown: 7, least: 0.85 },
} satisfies Record<Shape, object>;

interface Plate {
  width: number;
  height: number;
  radius: number;
}

/** Distance from a plate pixel to the outline, negative inside. */
function outline(x: number, y: number, { width, height, radius }: Plate): number {
  const r = radius - inset;
  const qx = Math.abs(x + 0.5 - width / 2) - width / 2 + inset + r;
  const qy = Math.abs(y + 0.5 - height / 2) - height / 2 + inset + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

/** Cases of different graders have different corners. Looks which arc lies on an edge, in all four corners at once. */
function cornerRadius(plate: Raster, shape: Shape): number {
  const { data, width, height, channels } = plate;
  const { from, to, unknown, least } = RADII[shape]; // of a slab rather too round than a corner of the table in the picture
  let best = { radius: unknown, share: least };
  const at = (v: number, most: number) => Math.max(0, Math.min(most - 1, Math.round(v)));
  /** The largest change of a colour over 4 pixels, straight across the arc. */
  const jump = (x: number, y: number, dx: number, dy: number) => {
    const p = (at(y + 2 * dy, height) * width + at(x + 2 * dx, width)) * channels;
    const q = (at(y - 2 * dy, height) * width + at(x - 2 * dx, width)) * channels;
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

/** The backdrop with both shadows, RGB, black under the middle of the slab. */
async function makeStage(
  { backdrop, shadowIntensity: shadows }: StudioSettings,
  plate: Plate,
  shape: Shape,
): Promise<Uint8Array> {
  const { width, height } = STAGE;
  const { left, top } = placeOnStage(plate);
  // A shadow has no detail, so a quarter of the size is enough.
  const k = 4;
  const [w, h] = [width / k, height / k];
  /** Offsets and blur in pixels as in CSS and canvas, where the sigma of the blur is half its size. */
  const shadow = async ([dx, dy, blur]: readonly [number, number, number]) => {
    const shape = Buffer.alloc(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        shape[y * w + x] =
          255 *
          Math.max(
            0,
            Math.min(
              1,
              0.5 -
                outline((x + 0.5) * k - 0.5 - left - dx, (y + 0.5) * k - 0.5 - top - dy, plate) / k,
            ),
          );
    // sharp makes three channels out of one, so one is taken back each time.
    const soft = await sharp(shape, { raw: { width: w, height: h, channels: 1 } })
      .blur(blur / 2 / k)
      .extractChannel(0)
      .raw()
      .toBuffer();
    return sharp(soft, { raw: { width: w, height: h, channels: 1 } })
      .resize(width, height, { kernel: 'cubic' })
      .extractChannel(0)
      .raw()
      .toBuffer();
  };
  const { contact: near, key: far } = SHADOWS[shape];
  const [contact, key] = await Promise.all([shadow(near), shadow(far)]);
  const [centre, edge] =
    backdrop === 'white'
      ? [
          [255, 255, 255],
          [255, 255, 255],
        ]
      : [
          [0xf8, 0xf9, 0xfa],
          [0xec, 0xee, 0xf2],
        ];
  const out = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const fy = (y / height - 0.5) ** 2;
    const behindSlab = y > top + plate.radius && y < top + plate.height - plate.radius;
    for (let x = 0; x < width; x++) {
      if (behindSlab && x === left + 10) x += plate.width - 20; // nobody sees what is under the slab
      const p = y * width + x;
      const away = Math.sqrt(2 * ((x / width - 0.5) ** 2 + fy));
      const lit =
        (1 - (0.22 * shadows * contact[p]!) / 255) * (1 - (0.14 * shadows * key[p]!) / 255);
      for (let c = 0; c < 3; c++)
        out[p * 3 + c] =
          (centre![c]! + (edge![c]! - centre![c]!) * away) * lit +
          shadowColour[c]! * (1 - lit) +
          0.5;
    }
  }
  return out;
}

/** Puts the straight plate on the stage. The result is RGB, 1440 x 2200. */
export async function compose(
  plate: Raster,
  settings: StudioSettings,
  shape: Shape = 'slab',
): Promise<Raster> {
  const { data, width, height, channels } = plate;
  const radius = cornerRadius(plate, shape);
  const size: Plate = { width, height, radius };
  const out = await makeStage(settings, size, shape);
  const place = placeOnStage(size);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const rim = Math.max(radius, 8);
      const nearEdge = x < rim || y < rim || x >= width - rim || y >= height - rim;
      const d = nearEdge ? outline(x, y, size) : -rim;
      if (d >= 0.5) continue;
      const i = (y * width + x) * channels;
      const o = ((y + place.top) * STAGE.width + x + place.left) * 3;
      const alpha = Math.min(1, 0.5 - d);
      // Colour of the table in the outermost pixels goes, their brightness stays.
      const keep = Math.max(0, Math.min(1, (-d - 1) / 4));
      const grey = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
      const light =
        settings.bevelHighlight && shape === 'slab' ? 0.35 * Math.max(0, 1 - Math.abs(d + 1.5)) : 0;
      for (let c = 0; c < 3; c++) {
        let v = grey + (data[i + c]! - grey) * keep;
        v += (255 - v) * light;
        out[o + c] = Math.round(v * alpha + out[o + c]! * (1 - alpha));
      }
    }
  return { data: out, ...STAGE, channels: 3 };
}
