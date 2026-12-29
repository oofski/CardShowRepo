import { crc32, deflateSync } from 'node:zlib';

import {
  checkSide,
  type Corners,
  DEFAULT_STUDIO_SETTINGS,
  type FoundNumber,
  type Point,
} from '@app/domain';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { BadPhotoError } from '../src/photos/decode.ts';
import { makePictures, type PictureRequest, type Pictures } from '../src/photos/pictures.ts';
import { runPictures } from '../src/photos/run.ts';
import { code, cornersAt, photograph, print, psaLabel, slab, toJpeg } from './slab/draw.ts';

/** Everything that comes out of one photo. The last pictures count. */
async function make(request: PictureRequest) {
  const results: Pictures[] = [];
  let numbers: FoundNumber[] = [];
  await makePictures(request, (result) => {
    if ('pictures' in result) results.push(result.pictures);
    else ({ numbers } = result);
  });
  const pictures = results.at(-1);
  if (pictures === undefined) throw new Error('No pictures');
  return { ...pictures, numbers, rounds: results.length };
}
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
    await make({ file, ...PLAIN });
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
    const { large, thumbnail, original } = await make({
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
    const small = await make({ file: await picture(300, 240).png().toBuffer(), ...PLAIN });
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
    const { large, thumbnail } = await make({ file, ...PLAIN });
    for (const made of [large, thumbnail]) {
      expect(made.toString('latin1')).not.toContain('SECRET');
      const { exif, xmp, icc, iptc } = await sharp(made).metadata();
      expect({ exif, xmp, icc, iptc }).toEqual({});
    }
  });

  it('turns a photo upright', async () => {
    // Orientation 6: the camera was held on its side, and red belongs at the top.
    const file = await picture().withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const { large } = await make({ file, ...PLAIN });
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
  ])('reads a photo with %s', async (_, open) => {
    const { large } = await make({ file: await open().toBuffer(), ...PLAIN });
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
  ])('names what is wrong with %s', async (_, open, problem) => {
    expect(await problemOf(await open())).toBe(problem);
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

describe('the studio picture of a slab', () => {
  const NUMBER = { grader: 'PSA', certNumber: '84512277' } as const;
  const [x, y] = [345, 330];
  const request = (file: Buffer, set: Corners | null = null): PictureRequest => ({
    file,
    slab: {
      shape: 'slab',
      number: NUMBER,
      corners: set && { state: 'set', corners: set },
      settings: DEFAULT_STUDIO_SETTINGS,
    },
  });
  const photo = photograph(slab(x, y, psaLabel(NUMBER.certNumber)));
  /** How far two pictures are apart, looked at from a distance. */
  async function difference(a: Buffer, b: Buffer): Promise<number> {
    const [one, two] = await Promise.all(
      [a, b].map((file) => sharp(file).resize(144, 220).raw().toBuffer()),
    );
    const sum = one?.reduce((total, value, at) => total + Math.abs(value - (two?.[at] ?? 0)), 0);
    return (sum ?? Infinity) / (one?.length ?? 1);
  }

  it('is made when the slab is found, with the number that is on it', async () => {
    const made = await make(request(await toJpeg(await photo)));
    expect(await sharp(made.large).metadata()).toMatchObject({ width: 1440, height: 2200 });
    expect(await sharp(made.thumbnail).metadata()).toMatchObject({ width: 360, height: 550 });
    expect(made).toMatchObject({ corners: null, checks: { cornerState: 'found' }, rounds: 1 });
    expect(checkSide(NUMBER, made.numbers)).toBe('match');
    const sizes = [made.large, made.thumbnail, made.original?.file ?? made.large];
    expect(sizes.map((file) => file.length < 1_200_000)).toEqual([true, true, true]);
    expect([made.large.length <= 450_000, made.thumbnail.length <= 50_000]).toEqual([true, true]);
  });

  it('is upright, also when the slab was not', async () => {
    const file = await toJpeg(await photo);
    const other = await sharp(file).rotate(180).jpeg({ quality: 95 }).toBuffer();
    const [upright, turned] = await Promise.all([make(request(file)), make(request(other))]);
    expect(turned.rounds).toBe(2);
    expect(await difference(upright.large, turned.large)).toBeLessThan(3);
    expect(checkSide(NUMBER, turned.numbers)).toBe('match');
  });

  it('uses the corners that someone has set, in pixels of the photo that was sent', async () => {
    const small = await toJpeg(await photo);
    const scale = 1.8; // so that it is larger than what we keep
    const large = await sharp(small).resize(2_700, 3_600).jpeg().toBuffer();
    const sent = cornersAt(x, y).map(([atX, atY]) => [atX * scale, atY * scale]);
    const [a, b] = await Promise.all([
      make(request(small, cornersAt(x, y))),
      make(request(large, sent as unknown as Corners)),
    ]);
    expect(await difference(a.large, b.large)).toBeLessThan(3);
    // From now on they belong to the original that we keep, and making the picture again gives the same.
    expect(b.corners?.[2].map(Math.round)).toEqual([1386, 2004]);
    expect(b.original?.type).toBe('image/webp');
    const again = await make(request(b.original?.file ?? large, b.corners));
    expect(await difference(b.large, again.large)).toBeLessThan(2);
  });

  it('stays upright for a person who sets the corners, whatever a sticker says', async () => {
    const sticker = [
      { x: 60, y: 960, width: 428, height: 176, colour: 0xffffff },
      ...code({ type: 'code128', text: NUMBER.certNumber, x: 100, y: 1_000, module: 4 }),
    ];
    const file = await toJpeg(await photograph(slab(x, y, [...print(20, 60, 24), ...sticker])));
    const made = await make(request(file, cornersAt(x, y)));
    expect(made).toMatchObject({ rounds: 1, corners: cornersAt(x, y) });
    expect(checkSide(NUMBER, made.numbers)).toBe('match');
  });

  it('is made of a slab that lies on its side, when someone sets the corners', async () => {
    const file = await toJpeg(await photo); // 1500 x 2000
    const [a, b, c, d] = cornersAt(x, y);
    const upright = await make(request(file, [a, b, c, d]));
    for (const angle of [90, 270]) {
      const place = ([atX, atY]: Point): Point =>
        angle === 90 ? [2_000 - atY, atX] : [atY, 1_500 - atX];
      const turned = await sharp(file).rotate(angle).jpeg({ quality: 95 }).toBuffer();
      const made = await make(request(turned, [place(a), place(b), place(c), place(d)]));
      expect(await difference(made.large, upright.large)).toBeLessThan(3);
    }
  });

  it('gives corners inside the photo to start from, also when the slab is cut off', async () => {
    const made = await make(request(await toJpeg(await photograph(slab(-40, 330)))));
    expect(made.checks?.cornerState).not.toBe('found');
    for (const [atX, atY] of made.checks?.foundCorners ?? []) {
      expect([atX >= 0 && atX <= 1_500, atY >= 0 && atY <= 2_000]).toEqual([true, true]);
    }
  });

  it('is not made when we are not sure where the slab is', async () => {
    const stack = [...slab(385, 365, psaLabel('11111111')), ...slab(x, y, psaLabel('84512277'))];
    const made = await make(request(await toJpeg(await photograph(stack))));
    expect(made.checks).toMatchObject({ cornerState: 'unsure', measured: null });
    // The whole photo shows instead, and it never says that the number is another one.
    expect(await sharp(made.large).metadata()).toMatchObject({ width: 1200, height: 1600 });
    expect(checkSide(NUMBER, made.numbers)).not.toBe('differs');
    const wrong = await make(
      request(await toJpeg(await photo), [
        [0, 0],
        [9, 0],
        [9, 9],
        [0, 9],
      ]),
    );
    expect(wrong).toMatchObject({
      corners: null,
      checks: { cornerState: 'unsure', foundCorners: null },
    });
  });

  it('keeps the photo as it was sent, without its metadata', async () => {
    const file = await sharp(await toJpeg(await photo))
      .keepIccProfile()
      .withExif({ IFD3: { GPSMapDatum: 'SECRET-PLACE' } })
      .jpeg({ quality: 90 })
      .toBuffer();
    expect(file.includes('SECRET')).toBe(true);
    const { original } = await make(request(file));
    expect(original?.type).toBe('image/jpeg');
    expect(original?.file.includes('SECRET')).toBe(false);
    const pixelsOf = (jpeg: Buffer) => sharp(jpeg).raw().toBuffer();
    expect(Buffer.compare(await pixelsOf(original?.file ?? file), await pixelsOf(file))).toBe(0);
  });

  it('is there although a photo is made to keep the reader of codes busy', async () => {
    const [width, height] = [1_800, 2_400];
    const data = new Uint8Array(width * height * 3);
    // The corner marks of QR codes, seven pixels wide and packed together.
    for (let at = 0; at < data.length; at += 1) {
      const [u, v] = [(Math.floor(at / 3) % width) % 8, Math.floor(at / 3 / width) % 8];
      const isDark = u < 7 && v < 7 && Math.max(Math.abs(u - 3), Math.abs(v - 3)) !== 2;
      data[at] = isDark ? 120 : 135; // pale, or the pictures would be too large
    }
    const file = await sharp(data, { raw: { width, height, channels: 3 } })
      .png()
      .toBuffer();
    const { signal } = new AbortController();
    const start = performance.now();
    const { pictures, numbers } = await runPictures(request(file), { timeoutMs: 20_000, signal });
    expect(pictures.large.length).toBeGreaterThan(0);
    expect(numbers).toEqual([]);
    expect(performance.now() - start).toBeLessThan(15_000);
  });
});

describe('the process for one photo', () => {
  const signal = new AbortController().signal;

  it('gives the pictures, or says what is wrong with the file', async () => {
    const file = await picture().jpeg().toBuffer();
    const { pictures } = await runPictures({ file, ...PLAIN }, { timeoutMs: 10_000, signal });
    const made = await sharp(pictures.large).metadata();
    expect(made).toMatchObject({ format: 'webp', width: 800 });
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
