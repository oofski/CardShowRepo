import type { Raster } from '@app/slab';
import sharp from 'sharp';

/** What is wrong with a file. Another try gives the same answer. The app turns each into advice. */
export type PhotoProblem =
  | 'missing'
  | 'too_large'
  | 'heic'
  | 'unsupported_type'
  | 'too_many_pixels'
  | 'too_small'
  | 'bad_shape'
  | 'animated'
  | 'too_grainy'
  | 'damaged'
  | 'failed';

export class BadPhotoError extends Error {
  readonly problem: PhotoProblem;
  constructor(problem: PhotoProblem) {
    super(`photo refused: ${problem}`);
    this.name = 'BadPhotoError';
    this.problem = problem;
  }
}

const LIMITS = {
  /** The app sends 2400 pixels on the long side. This leaves room, and keeps memory in bounds. */
  pixels: 16_000_000,
  shortSide: 200,
  longToShort: 5,
  /** Encoders write 1 to 11. Each one costs a pass over the whole picture, and only a few bytes. */
  jpegScans: 30,
};

// Only these three decoders can run. The code for SVG, TIFF, HEIF and others stays out of reach.
sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({
  operation: ['VipsForeignLoadJpegBuffer', 'VipsForeignLoadPngBuffer', 'VipsForeignLoadWebpBuffer'],
});
sharp.cache(false); // every photo is different
sharp.concurrency(1);

/** Looks at the bytes. The type that the uploader names means nothing. */
function typeOf(file: Buffer): 'jpeg' | 'png' | 'webp' {
  const text = (from: number, to: number) => file.toString('latin1', from, to);
  if (text(0, 3) === '\xff\xd8\xff') return 'jpeg';
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp';
  const isHeic = text(4, 8) === 'ftyp' && /^(?:hei[cxms]|hev[cxms]|mif1|msf1)$/.test(text(8, 12));
  throw new BadPhotoError(isHeic ? 'heic' : 'unsupported_type');
}

/** Bare pixels, together with the size that the photo had before we made it smaller. */
export interface DecodedPhoto extends Raster {
  data: Buffer;
  uploaded: Size;
}
/** Width and height of the upright upload. Corners that a client sends are in its pixels. */
export interface Size {
  width: number;
  height: number;
}

// 'warning' would also refuse the photos of some Samsung phones. 'error' still notices a cut-off file.
const options = { autoOrient: true, failOn: 'error', limitInputPixels: LIMITS.pixels } as const;

/** Only width and height of the upright photo, from an original that we have kept. */
export async function sizeOf(original: Buffer): Promise<Size> {
  typeOf(original);
  const { width, height } = (await decode(() => sharp(original, options).metadata())).autoOrient;
  return { width, height };
}

/**
 * Checks an upload and decodes it to bare pixels: upright, sRGB, 8 bits, nothing see-through. Pictures
 * that are made from these cannot hold anything else from the upload, such as where it was taken.
 */
export async function decodePhoto(file: Buffer, longSide?: number): Promise<DecodedPhoto> {
  const type = typeOf(file);
  if (type === 'jpeg' && countScans(file) > LIMITS.jpegScans) throw new BadPhotoError('damaged');
  const input = type === 'png' ? withoutPngText(file) : file;

  const { pages = 1, autoOrient } = await decode(() => sharp(input, options).metadata());
  const { width, height } = autoOrient;
  const uploaded = { width, height };
  const [short, long] = [Math.min(width, height), Math.max(width, height)];
  if (pages > 1) throw new BadPhotoError('animated');
  if (short < LIMITS.shortSide) throw new BadPhotoError('too_small');
  if (long > short * LIMITS.longToShort) throw new BadPhotoError('bad_shape');

  const { data, info } = await decode(() => {
    const picture = sharp(input, options);
    if (longSide !== undefined) {
      picture.resize({
        width: longSide,
        height: longSide,
        fit: 'inside',
        withoutEnlargement: true,
      });
    }
    return picture
      .flatten({ background: '#ffffff' })
      .toColourspace('srgb')
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  });
  if (info.channels === 3)
    return { data, width: info.width, height: info.height, channels: 3, uploaded };
  // A grey picture comes with one channel.
  const colour = await sharp(data, { raw: info }).toColourspace('srgb').raw().toBuffer();
  return { data: colour, width: info.width, height: info.height, channels: 3, uploaded };
}

/** Counts in the first picture only: a motion photo has a video behind it, whose bytes look like scans. */
function countScans(jpeg: Buffer): number {
  let scans = 0;
  let at = 2;
  while (at + 4 <= jpeg.length) {
    const marker = jpeg[at + 1] ?? 0;
    if (jpeg[at] !== 0xff || marker === 0xff) {
      at += 1; // the decoder skips such bytes too
      continue;
    }
    if (marker === 0xd9) break; // the end of the picture
    const hasNoLength = marker <= 0x01 || (marker >= 0xd0 && marker <= 0xd8);
    if (marker === 0xda) scans += 1;
    at += hasNoLength ? 2 : 2 + jpeg.readUInt16BE(at + 2);
  }
  return scans;
}

const PNG_CHUNKS = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'iCCP',
  'sRGB',
  'gAMA',
  'cHRM',
  'cICP',
  'eXIf',
]);

/** Texts in a PNG are compressed. One megabyte can unpack to gigabytes while only the header is read. */
function withoutPngText(png: Buffer): Buffer {
  const parts = [png.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= png.length) {
    const end = at + 12 + png.readUInt32BE(at);
    if (PNG_CHUNKS.has(png.toString('latin1', at + 4, at + 8))) parts.push(png.subarray(at, end));
    at = end;
  }
  if (at < png.length) parts.push(png.subarray(at)); // cut off, and the decoder says so
  return Buffer.concat(parts);
}

/** How sharp's messages about a bad file begin. Its errors have no code. */
const FILE_FAULT = /^(?:Input (?:buffer|image) |VipsJpeg: |vipspng: |webp: |webp2vips: |VipsIcc: )/;

/** Tells a bad file from a machine in trouble. Only the second is worth another try. */
async function decode<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (!FILE_FAULT.test(message) || /memory/i.test(message)) throw error;
    throw new BadPhotoError(message.includes('pixel limit') ? 'too_many_pixels' : 'damaged');
  }
}
