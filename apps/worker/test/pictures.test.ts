import { crc32, deflateSync } from 'node:zlib';

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { BadPhotoError } from '../src/photos/decode.ts';
import { makePictures } from '../src/photos/pictures.ts';
import { runPictures } from '../src/photos/run.ts';

const PLAIN = { slab: null };
/** Red on the left, blue on the right. */
const picture = (width = 800, height = 600) =>
  sharp({ create: { width, height, channels: 3, background: '#d01010' } }).composite([
    {
      input: {
        create: { width: Math.floor(width / 2), height, channels: 3, background: '#1010d0' },
      },
      gravity: 'east',
    },
  ]);
const problemOf = async (file: Buffer) => {
  try {
    await makePictures({ file, ...PLAIN });
  } catch (error) {
    if (error instanceof BadPhotoError) return error.problem;
    throw error;
  }
  return 'accepted';
};
/** The colours of the pixels at some places, from 0 to 1. */
async function coloursAt(file: Buffer, places: [number, number][]): Promise<string[]> {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  return places.map(([x, y]) => {
    const at =
      (Math.floor(y * info.height) * info.width + Math.floor(x * info.width)) * info.channels;
    const [red = 0, , blue = 0] = data.subarray(at, at + 3);
    return red > blue ? 'red' : 'blue';
  });
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(data.length);
  sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
}

/** A valid progressive JPEG that goes over the whole picture again and again, with a few bytes for each. */
async function withScans(count: number): Promise<Buffer> {
  const jpeg = await picture().jpeg({ progressive: true, optimiseScans: false }).toBuffer();
  const segments: { marker: number; bytes: Buffer }[] = [];
  let at = 2;
  while (jpeg[at + 1] !== 0xd9) {
    const marker = jpeg[at + 1] ?? 0;
    let end = at + 2 + jpeg.readUInt16BE(at + 2);
    if (marker === 0xda) while (jpeg[end] !== 0xff || jpeg[end + 1] === 0) end += 1;
    segments.push({ marker, bytes: Buffer.from(jpeg.subarray(at, end)) });
    at = end;
  }
  // The first pass for the fine detail of one colour, and the table that belongs to it.
  const index = segments.findIndex(
    ({ marker, bytes }) => marker === 0xda && bytes[4] === 1 && (bytes[7] ?? 0) > 0,
  );
  const scan = segments[index]?.bytes ?? Buffer.alloc(0);
  scan[scan.readUInt16BE(2) + 1] = 0; // at full precision, which can be repeated
  const table = segments.slice(0, index).findLast(({ marker }) => marker === 0xc4);
  const before = segments.slice(0, index);
  const others = before.filter(({ marker }) => marker === 0xda).length;
  return Buffer.concat([
    jpeg.subarray(0, 2),
    ...before.map(({ bytes }) => bytes),
    table?.bytes ?? Buffer.alloc(0),
    ...Array.from({ length: count - others }, () => scan),
    Buffer.from('ffd9', 'hex'),
  ]);
}

describe('making pictures', () => {
  it('gives a large one and a small one, and never enlarges', async () => {
    const { large, thumbnail, original } = await makePictures({
      file: await picture(2_400, 1_200).jpeg().toBuffer(),
      ...PLAIN,
    });
    expect(await sharp(large).metadata()).toMatchObject({
      format: 'webp',
      width: 1_600,
      height: 800,
    });
    expect(await sharp(thumbnail).metadata()).toMatchObject({ width: 400, height: 200 });
    expect(original).toBeNull();
    const small = await makePictures({ file: await picture(300, 240).png().toBuffer(), ...PLAIN });
    expect(await sharp(small.large).metadata()).toMatchObject({ width: 300, height: 240 });
  });

  it('forgets where and with what the photo was taken', async () => {
    const file = await picture()
      .withExif({
        IFD0: { Make: 'SECRET-PHONE', Artist: 'SECRET-NAME' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '40/1 26/1 46/1', GPSMapDatum: 'SECRET-PLACE' },
      })
      .withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"><a>SECRET-XMP</a></x:xmpmeta>')
      .jpeg()
      .toBuffer();
    expect(file.toString('latin1')).toContain('SECRET-PLACE');
    const { large, thumbnail } = await makePictures({ file, ...PLAIN });
    for (const made of [large, thumbnail]) {
      expect(made.toString('latin1')).not.toContain('SECRET');
      const { exif, xmp, icc, iptc } = await sharp(made).metadata();
      expect({ exif, xmp, icc, iptc }).toEqual({});
    }
  });

  it('turns a photo upright', async () => {
    // Orientation 6: the camera was held on its side, and red belongs at the top.
    const file = await picture().withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const { large } = await makePictures({ file, ...PLAIN });
    expect(await sharp(large).metadata()).toMatchObject({ width: 600, height: 800 });
    expect(
      await coloursAt(large, [
        [0.5, 0.1],
        [0.5, 0.9],
      ]),
    ).toEqual(['red', 'blue']);
  });

  it.each([
    ['grey', () => picture().toColourspace('b-w').jpeg()],
    ['printed colours', () => picture().toColourspace('cmyk').jpeg()],
    ['16 bits', () => picture().toColourspace('rgb16').png()],
    ['see-through', () => picture().ensureAlpha(0.5).webp()],
  ])('reads a photo with %s', async (_, make) => {
    const { large } = await makePictures({ file: await make().toBuffer(), ...PLAIN });
    expect(await sharp(large).metadata()).toMatchObject({ space: 'srgb', channels: 3, width: 800 });
  });
});

describe('refusing files', () => {
  it.each<[string, () => Buffer | Promise<Buffer>, string]>([
    ['nothing', () => Buffer.alloc(0), 'unsupported_type'],
    ['a text', () => Buffer.from('<html>'), 'unsupported_type'],
    [
      'an SVG, which can load other files',
      () => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      'unsupported_type',
    ],
    [
      'an iPhone photo in HEIC',
      () => Buffer.from('\0\0\0\x18ftypheic\0\0\0\0mif1heic', 'latin1'),
      'heic',
    ],
    [
      'a file that was cut off',
      async () => {
        const file = await picture().jpeg().toBuffer();
        return file.subarray(0, file.length / 2);
      },
      'damaged',
    ],
    ['a stamp', () => picture(150, 150).png().toBuffer(), 'too_small'],
    ['a ribbon', () => picture(2_000, 300).png().toBuffer(), 'bad_shape'],
    [
      'too many pixels in a small file',
      () => picture(5_000, 4_000).png().toBuffer(),
      'too_many_pixels',
    ],
    [
      'a moving picture',
      () =>
        sharp([Buffer.alloc(300 * 300 * 3), Buffer.alloc(300 * 300 * 3, 9)], {
          raw: { width: 300, height: 300, channels: 3 },
          join: { animated: true },
        })
          .webp({ loop: 0 })
          .toBuffer(),
      'animated',
    ],
  ])('names what is wrong with %s', async (_, make, problem) => {
    expect(await problemOf(await make())).toBe(problem);
  });

  it('refuses a JPEG that asks for a hundred passes', async () => {
    const jpeg = await withScans(20);
    expect(await problemOf(jpeg)).toBe('accepted');
    expect(await problemOf(await withScans(100))).toBe('damaged');
    // Bytes behind the picture are the video of a motion photo, and can look like passes.
    const video = Buffer.from('ffda0002'.repeat(100), 'hex');
    expect(await problemOf(Buffer.concat([jpeg, video]))).toBe('accepted');
  });

  it('does not unpack the texts in a PNG', async () => {
    const png = await picture().png().toBuffer();
    const packed = deflateSync(Buffer.alloc(40_000_000, 'A'));
    const text = (name: string) =>
      pngChunk('zTXt', Buffer.concat([Buffer.from(`${name}\0\0`), packed]));
    const header = 8 + 25; // the signature and IHDR
    const file = Buffer.concat([
      png.subarray(0, header),
      ...Array.from({ length: 20 }, (_, index) => text(`k${index}`)),
      png.subarray(header),
    ]);
    expect(file.length).toBeLessThan(1_000_000);
    const peak = () => process.resourceUsage().maxRSS / 1024;
    const before = peak();
    expect(await problemOf(file)).toBe('accepted');
    expect(peak() - before).toBeLessThan(100); // of 800 megabytes
  });
});

describe('the process for one photo', () => {
  const signal = new AbortController().signal;

  it('gives the pictures, or says what is wrong with the file', async () => {
    const file = await picture().jpeg().toBuffer();
    const { large } = await runPictures({ file, ...PLAIN }, { timeoutMs: 10_000, signal });
    expect(await sharp(large).metadata()).toMatchObject({ format: 'webp', width: 800 });
    const wrong = runPictures({ file: Buffer.from('x'), ...PLAIN }, { timeoutMs: 10_000, signal });
    await expect(wrong).rejects.toMatchObject({ problem: 'unsupported_type' });
  });

  it('is stopped when it takes too long, and that is not blamed on the file', async () => {
    const file = await picture().jpeg().toBuffer();
    const slow = runPictures({ file, ...PLAIN }, { timeoutMs: 1, signal });
    await expect(slow).rejects.toThrow('SIGKILL');
    await expect(slow).rejects.not.toBeInstanceOf(BadPhotoError);
  });
});
