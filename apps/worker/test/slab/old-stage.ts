// A picture as the stage made it until D56, from the straight plate. Such pictures are still there, and D82 finds the card
// on them. The sizes, the ground and the two shadows are those of the code from then.
import { placeOnStage, type Raster, type Shape, STAGE } from '@app/slab';
import sharp from 'sharp';

const SHADOWS = {
  slab: { contact: [0, 6, 14], key: [12, 22, 38] },
  card: { contact: [0, 3, 8], key: [7, 13, 26] },
} as const;

/** @param radius of its corners, on the plate. What one sees begins 2 pixels inside of it */
export async function oldStage(plate: Raster, shape: Shape, radius: number): Promise<Raster> {
  const { width, height } = STAGE;
  const { left, top } = placeOnStage(plate);
  const away = (x: number, y: number) => {
    const r = radius - 2;
    const qx = Math.abs(x + 0.5 - plate.width / 2) - plate.width / 2 + 2 + r;
    const qy = Math.abs(y + 0.5 - plate.height / 2) - plate.height / 2 + 2 + r;
    return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
  };
  const raw = { width, height, channels: 1 } as const;
  const shadow = async ([right, down, blur]: readonly [number, number, number]) => {
    const under = Buffer.alloc(width * height);
    for (let at = 0; at < under.length; at += 1) {
      const [x, y] = [at % width, Math.floor(at / width)];
      under[at] = away(x - left - right, y - top - down) < 0 ? 255 : 0;
    }
    return sharp(under, { raw })
      .blur(blur / 2)
      .extractChannel(0)
      .raw()
      .toBuffer();
  };
  const [contact, key] = await Promise.all([
    shadow(SHADOWS[shape].contact),
    shadow(SHADOWS[shape].key),
  ]);
  const [centre, edge] = [
    [0xf8, 0xf9, 0xfa],
    [0xec, 0xee, 0xf2],
  ] as const;
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * width + x;
      const [u, v] = [x - left, y - top];
      const isOn = u >= 0 && v >= 0 && u < plate.width && v < plate.height && away(u, v) < 0;
      const far = Math.sqrt(2 * ((x / width - 0.5) ** 2 + (y / height - 0.5) ** 2));
      const lit = (1 - (0.22 * (contact[at] ?? 0)) / 255) * (1 - (0.14 * (key[at] ?? 0)) / 255);
      for (const c of [0, 1, 2] as const) {
        data[at * 3 + c] = isOn
          ? (plate.data[(v * plate.width + u) * 3 + c] ?? 0)
          : (centre[c] + (edge[c] - centre[c]) * far) * lit + 12 * (1 - lit);
      }
    }
  }
  return { data, width, height, channels: 3 };
}
