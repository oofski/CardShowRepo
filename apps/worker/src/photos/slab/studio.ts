/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { StudioSettings } from '@app/domain';
import sharp from 'sharp';
import type { Raster } from './geometry.ts';

/** Every studio picture has the slab at the same place, so front and back never jump. */
export const plateSize = { width: 1200, height: 1980 };
export const frame = { width: 1440, height: 2200, left: 120, top: 110 };
/** The outer 2 pixels (0.14 mm of clear plastic) are given up. They hold a mix of slab and table. */
const inset = 2;
const shadowColour = [0x0a, 0x0d, 0x12] as const;

/** Distance from a plate pixel to the outline, negative inside. */
function outline(x: number, y: number, radius: number): number {
  const { width, height } = plateSize;
  const r = radius - inset;
  const qx = Math.abs(x + 0.5 - width / 2) - width / 2 + inset + r;
  const qy = Math.abs(y + 0.5 - height / 2) - height / 2 + inset + r;
  return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
}

/** Cases of different graders have different corners. Looks which arc lies on an edge, in all four corners at once. */
function cornerRadius(plate: Raster): number {
  const { data, width, height, channels } = plate;
  const unknown = 52; // rather too round than a corner of the table in the picture
  let best = { radius: unknown, share: 0.6 };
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
  for (let radius = 20; radius <= 100; radius += 2) {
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
  radius: number,
): Promise<Uint8Array> {
  const { width, height, left, top } = frame;
  // A shadow has no detail, so a quarter of the size is enough.
  const k = 4;
  const [w, h] = [width / k, height / k];
  /** Offsets and blur in pixels as in CSS and canvas, where the sigma of the blur is half its size. */
  const shadow = async (dx: number, dy: number, blur: number) => {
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
                outline((x + 0.5) * k - 0.5 - left - dx, (y + 0.5) * k - 0.5 - top - dy, radius) /
                  k,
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
  const [contact, key] = await Promise.all([shadow(0, 6, 14), shadow(12, 22, 38)]);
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
    const behindSlab = y > top + radius && y < top + plateSize.height - radius;
    for (let x = 0; x < width; x++) {
      if (behindSlab && x === left + 10) x += plateSize.width - 20; // nobody sees what is under the slab
      const p = y * width + x;
      const far = Math.sqrt(2 * ((x / width - 0.5) ** 2 + fy));
      const lit =
        (1 - (0.22 * shadows * contact[p]!) / 255) * (1 - (0.14 * shadows * key[p]!) / 255);
      for (let c = 0; c < 3; c++)
        out[p * 3 + c] =
          (centre![c]! + (edge![c]! - centre![c]!) * far) * lit +
          shadowColour[c]! * (1 - lit) +
          0.5;
    }
  }
  return out;
}

/** Puts the straight plate on the stage. The result is RGB, 1440 x 2200. */
export async function compose(plate: Raster, settings: StudioSettings): Promise<Raster> {
  const radius = cornerRadius(plate);
  const out = await makeStage(settings, radius);
  const { data, width, height, channels } = plate;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const nearEdge = x < radius || y < radius || x >= width - radius || y >= height - radius;
      const d = nearEdge ? outline(x, y, radius) : -radius;
      if (d >= 0.5) continue;
      const i = (y * width + x) * channels;
      const o = ((y + frame.top) * frame.width + x + frame.left) * 3;
      const alpha = Math.min(1, 0.5 - d);
      // Colour of the table in the outermost pixels goes, their brightness stays.
      const keep = Math.max(0, Math.min(1, (-d - 1) / 4));
      const grey = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
      const light = settings.bevelHighlight ? 0.35 * Math.max(0, 1 - Math.abs(d + 1.5)) : 0;
      for (let c = 0; c < 3; c++) {
        let v = grey + (data[i + c]! - grey) * keep;
        v += (255 - v) * light;
        out[o + c] = Math.round(v * alpha + out[o + c]! * (1 - alpha));
      }
    }
  return { data: out, width: frame.width, height: frame.height, channels: 3 };
}
