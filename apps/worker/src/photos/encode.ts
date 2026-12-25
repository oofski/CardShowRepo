import sharp from 'sharp';

import { BadPhotoError } from './decode.ts';
import type { Raster } from './slab/geometry.ts';

/** The size budget of docs/SLAB_CAPTURE.md: 1.7 MB for one side of a slab, and 3.4 MB for both. */
export const MOST_BYTES = { original: 1_200_000, large: 450_000, thumbnail: 50_000 };

const LOWEST_QUALITY = 40;
/** The size of a WebP falls by about 4.5 % per step above quality 74, and by about 1.4 % below. */
function lowerQuality(quality: number, excess: number): number {
  const steep = Math.max(0, quality - 74);
  const steps = excess <= steep * 0.045 ? excess / 0.045 : steep + (excess - steep * 0.045) / 0.014;
  return Math.max(LOWEST_QUALITY, Math.floor(quality - steps) - 1);
}

export interface Encoding {
  quality: number;
  mostBytes: number;
  /** Makes the picture smaller, never larger. */
  size?: { width: number; height: number };
  effort?: number;
}

/** Makes a WebP file. A grainy photo gets a lower quality until it fits. */
export async function encode(
  { data, width, height, channels }: Raster,
  { quality, mostBytes, size, effort = 4 }: Encoding,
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
    const file = await pixels.clone().webp({ quality, effort }).toBuffer();
    if (file.length <= mostBytes) return { file, quality };
    if (quality === LOWEST_QUALITY) throw new BadPhotoError('too_grainy');
    quality = lowerQuality(quality, Math.log(file.length / mostBytes));
  }
}
