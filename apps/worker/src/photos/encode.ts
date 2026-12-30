import type { Raster } from '@app/slab';
import sharp from 'sharp';

import { BadPhotoError } from './decode.ts';

/** The size budget of docs/SLAB_CAPTURE.md: 1.7 MB for one side of a slab, and 3.4 MB for both. */
export const MOST_BYTES = { original: 1_200_000, large: 450_000, thumbnail: 50_000 };
/** The picture on white is not a part of it: it goes after some hours. */
export const WHITE_BYTES = 450_000;

/** A JPEG needs more bytes for the same picture. Everything that fits as a WebP has to fit there too. */
const LOWEST_QUALITY = { webp: 40, jpeg: 10 };
/** The size of a WebP falls by about 4.5 % per step above quality 74, and by about 1.4 % below. */
function lowerQuality(quality: number, excess: number, lowest: number): number {
  const steep = Math.max(0, quality - 74);
  const steps = excess <= steep * 0.045 ? excess / 0.045 : steep + (excess - steep * 0.045) / 0.014;
  return Math.max(lowest, Math.floor(quality - steps) - 1);
}

export interface Encoding {
  quality: number;
  mostBytes: number;
  /** Makes the picture smaller, never larger. */
  size?: { width: number; height: number };
  effort?: number;
  type?: 'webp' | 'jpeg';
  /** Below this it gives up. */
  lowest?: number;
}

/** Makes a WebP file, or a JPEG. A grainy photo gets a lower quality until it fits. */
export async function encode(
  { data, width, height, channels }: Raster,
  { quality, mostBytes, size, effort = 4, type = 'webp', lowest = LOWEST_QUALITY[type] }: Encoding,
): Promise<{ file: Buffer; quality: number }> {
  let pixels = sharp(data, { raw: { width, height, channels } });
  if (size !== undefined) {
    const small = await pixels
      .resize({ ...size, fit: 'inside', withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    pixels = sharp(small.data, { raw: { ...small.info, channels } });
  }
  for (;;) {
    const copy = pixels.clone();
    const file = await (
      type === 'jpeg' ? copy.jpeg({ quality }) : copy.webp({ quality, effort })
    ).toBuffer();
    if (file.length <= mostBytes) return { file, quality };
    if (quality === lowest) throw new BadPhotoError('too_grainy');
    quality = lowerQuality(quality, Math.log(file.length / mostBytes), lowest);
  }
}
