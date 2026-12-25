import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { BadPhotoError } from '../src/photos/decode.ts';
import { barePhotoFile } from '../src/photos/photo-file.ts';
import {
  jpegBlock,
  jpegFixtures,
  phoneExif,
  pixels,
  webpBlock,
  webpFixtures,
} from './photo-fixtures.ts';

const WITH_RESTART_MARKERS = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAYACgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/90ABAAB/9oADAMBAAIRAxEAPwCSW38+BZ2Rmuk8wySPCuCASm3p83BwSTnByOcmlnWSWIzRJELXzsSqhZUjb72/bxxhWA+uc5zUFtCJ4gYp5FNsEVmYhpMsxAwA2H4YcgFSuSASVq1cW5yptXRYojtjaMBNrgBiVK4IBORg85ycHByAf//QbEBPbOPs1spjO54w5GepX7ynBwC3zdM5J6ippJoFVY7WTYTC5zsaTAOWK85ZjtKkdjhcEAYqC0W0nvZJZLraIXJiJVSF2sVZxkDdxsI5O0HoehZbfb7ez8qRJIpFdjcnzCV++DwP4WJbOVBHPTsAD//RXzUlihMq/aDNOQwtf3Zkc7sEZxzgo3UYA5A4yVcDBrueGORXS3iTG1Mchk5zubglj95eoJ5xRQB//9JQIjNuhO5VlaMO7EQlRuIIYH1IOeRx9MrFFc2kkVo8TrNEvnBombzG64KgZyCRjOPoOtFFAH//0yAW+nzrKvlzTxyE72C/uBhQM8FlyuW254IPOScRH+zJYI5o5NhifOFlZDEg6YGc8cDDcgtzkcAooA//1HQi4S7V41mtiEMaxMkgHyEkk4ynpyT0+XHRiUUUAf/Z',
  'base64',
);

const STORED_AS_RGB = Buffer.from(
  '/9j/7gAOQWRvYmUAZAAAAAAA/9sAQwAGBAUGBQQGBgUGBwcGCAoQCgoJCQoUDg8MEBcUGBgXFBYWGh0lHxobIxwWFiAsICMmJykqKRkfLTAtKDAlKCko/8AAEQgAEAAgAwERAAIRAAMRAP/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/aAAwDAQACAAMAAD8A9grwqvJK+D6+oK6iiiivvCvl+uXooor4Pr6grqKKKK+8K+X65ev/2Q==',
  'base64',
);

const files = {
  ...(await jpegFixtures()),
  ...Object.fromEntries(
    Object.entries(await webpFixtures()).map(([name, file]) => [`webp ${name}`, file]),
  ),
};

/** The decoded picture as it lies in the file: before the profile and the orientation are applied. */
const stored = async (file: Uint8Array) =>
  hash(await sharp(file, { failOn: 'warning' }).keepIccProfile().raw().toBuffer());
/** The picture as people see it: upright and in sRGB. */
const shown = async (file: Uint8Array) =>
  hash(
    await sharp(file, { failOn: 'warning', autoOrient: true })
      .toColourspace('srgb')
      .raw()
      .toBuffer(),
  );
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

test.each(Object.entries(files))(
  '%s: same picture, nothing private left',
  async (_name, { clean, full }) => {
    expect(full.toString('latin1').match(/SECRET/g)?.length).toBeGreaterThan(10);
    const bare = barePhotoFile(full);
    expect(bare.file.includes('SECRET')).toBe(false);
    expect(await stored(bare.file)).toBe(await stored(full));
    expect(await shown(bare.file)).toBe(await shown(full));

    const [before, after] = await Promise.all([
      sharp(clean).metadata(),
      sharp(bare.file).metadata(),
    ]);
    expect(hash(after.icc ?? Buffer.alloc(0))).toBe(hash(before.icc ?? Buffer.alloc(0)));
    expect(after.exif?.length).toBeLessThan(40);
    for (const key of ['xmp', 'iptc', 'comments', 'tifftagPhotoshop'] as const)
      expect(after[key]).toBeUndefined();
  },
);

test.each([1, 2, 3, 4, 5, 6, 7, 8])('orientation %i survives', async (orientation) => {
  for (const big of [false, true]) {
    const jpeg = await (await pixels(64, 40)).jpeg().toBuffer();
    const exif = jpegBlock(
      0xe1,
      Buffer.concat([Buffer.from('Exif\0\0'), phoneExif(orientation, big)]),
    );
    const full = Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
    const bare = barePhotoFile(full);
    expect((await sharp(bare.file).metadata()).orientation ?? 1).toBe(orientation);
    expect(await shown(bare.file)).toBe(await shown(full));
  }
});

test('an orientation that is not stored as a 16-bit number', async () => {
  const jpeg = await (await pixels(64, 40)).jpeg().toBuffer();
  const entry = (type: number, count: number, big: boolean, value: number[]) => {
    const head = big
      ? [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12]
      : [0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1];
    const rest = big ? [0, type, 0, 0, 0, count] : [type, 0, count, 0, 0, 0];
    return jpegBlock(
      0xe1,
      Buffer.from([...Buffer.from('Exif\0\0'), ...head, ...rest, ...value, 0, 0, 0, 0]),
    );
  };
  for (const [block, expected] of [
    [entry(4, 1, false, [6, 0, 0, 0]), 6],
    [entry(4, 1, true, [0, 0, 0, 6]), 6],
    [entry(1, 1, true, [6, 0, 0, 0]), 6],
    [entry(9, 1, true, [0, 0, 0, 6]), 6],
    [entry(3, 0, false, [6, 0, 0, 0]), 1], // says that it holds no value
    [entry(2, 1, false, [6, 0, 0, 0]), 1], // text
  ] as const) {
    const full = Buffer.concat([jpeg.subarray(0, 2), block, jpeg.subarray(2)]);
    expect((await sharp(barePhotoFile(full).file).metadata()).orientation ?? 1).toBe(expected);
    expect(await shown(barePhotoFile(full).file)).toBe(await shown(full));
  }
});

test('a colour profile that is written carelessly', async () => {
  const jpeg = await (await pixels(64, 40)).withIccProfile('p3').jpeg().toBuffer();
  const icc = (await sharp(jpeg).metadata()).icc ?? Buffer.alloc(0);
  const plain = barePhotoFile(await (await pixels(64, 40)).jpeg().toBuffer()).file;
  const part = (number: number, of: number, bytes: Uint8Array) =>
    jpegBlock(
      0xe2,
      Buffer.concat([Buffer.from(`ICC_PROFILE\0`), Buffer.from([number, of]), bytes]),
    );
  const withBlocks = (...blocks: Buffer[]) =>
    Buffer.concat([plain.subarray(0, 2), ...blocks, plain.subarray(2)]);
  const good = {
    'two parts, the second first': withBlocks(
      part(2, 2, icc.subarray(200)),
      part(1, 2, icc.subarray(0, 200)),
    ),
    'twice the same': withBlocks(part(1, 1, icc), part(1, 1, icc)),
    'wrong number of parts': withBlocks(part(1, 2, icc)),
    'text behind its end': withBlocks(part(1, 1, Buffer.concat([icc, Buffer.from('SECRET')]))),
  };
  for (const file of Object.values(good)) {
    const bare = barePhotoFile(file).file;
    expect(hash((await sharp(bare).metadata()).icc ?? Buffer.alloc(0))).toBe(hash(icc));
    expect(await shown(bare)).toBe(await shown(file));
    expect(bare.includes('SECRET')).toBe(false);
  }
  // Something else under that name, or far too much, says nothing about the colours.
  const huge = Buffer.alloc(4_100_000);
  icc.copy(huge);
  huge.writeUInt32BE(huge.length);
  const parts = Array.from({ length: 70 }, (_, i) =>
    part(i + 1, 70, huge.subarray(i * 60_000, (i + 1) * 60_000)),
  );
  for (const file of [withBlocks(part(1, 1, Buffer.alloc(500, 'SECRET'))), withBlocks(...parts)])
    expect(barePhotoFile(file).file.equals(plain)).toBe(true);
});

test('a file without anything private stays as it is, and a second run changes nothing', async () => {
  for (const { full } of Object.values(files)) {
    const once = barePhotoFile(full).file;
    expect(barePhotoFile(once).file.equals(once)).toBe(true);
  }
  const webp = await (await pixels(64, 40)).webp().toBuffer();
  expect(barePhotoFile(webp).file.equals(webp)).toBe(true);
});

test('restart markers belong to the picture', async () => {
  expect(await stored(barePhotoFile(WITH_RESTART_MARKERS).file)).toBe(
    await stored(WITH_RESTART_MARKERS),
  );
});

test('the two blocks that name the colour model stay', async () => {
  // Without its Adobe block this file would be read as YCbCr: green and pink.
  const { file } = barePhotoFile(STORED_AS_RGB);
  expect(await stored(file)).toBe(await stored(STORED_AS_RGB));
  const [red = 0, green = 0] = await sharp(file).raw().toBuffer();
  expect([red > 180, green < 60]).toEqual([true, true]);
  // The other way round: JFIF says YCbCr and wins over an Adobe block that says RGB.
  const jpeg = await (await pixels(64, 40)).jpeg().toBuffer();
  const both = Buffer.concat([
    jpeg.subarray(0, 2),
    jpegBlock(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0'),
    jpegBlock(0xee, 'Adobe\0\x64\0\0\0\0\0SECRET'),
    jpeg.subarray(2),
  ]);
  expect(await stored(both)).toBe(await stored(jpeg));
  expect(await stored(barePhotoFile(both).file)).toBe(await stored(jpeg));
  expect(barePhotoFile(both).file.includes('SECRET')).toBe(false);
});

test('text between the scans of a progressive JPEG', async () => {
  const jpeg = await (await pixels(320, 200)).jpeg({ progressive: true }).toBuffer();
  const second = jpeg.indexOf(
    Buffer.from([0xff, 0xda]),
    jpeg.indexOf(Buffer.from([0xff, 0xda])) + 2,
  );
  const full = Buffer.concat([
    jpeg.subarray(0, second),
    jpegBlock(0xfe, 'SECRET'),
    jpegBlock(0xe1, 'SECRET'),
    jpeg.subarray(second),
  ]);
  expect(barePhotoFile(full).file.equals(barePhotoFile(jpeg).file)).toBe(true);

  // Decoders read the orientation before the first scan only.
  const late = Buffer.concat([
    jpeg.subarray(0, second),
    jpegBlock(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), phoneExif(3)])),
    jpeg.subarray(second),
  ]);
  expect((await sharp(late).metadata()).orientation).toBeUndefined();
  expect((await sharp(barePhotoFile(late).file).metadata()).orientation).toBeUndefined();
});

const start = Buffer.from([0xff, 0xd8]);
const webpOf = (...blocks: Buffer[]) => {
  const body = Buffer.concat([Buffer.from('WEBP'), ...blocks]);
  const head = Buffer.from('RIFF\0\0\0\0');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
};

const problem = (file: Buffer) => {
  try {
    barePhotoFile(file);
  } catch (error) {
    if (error instanceof BadPhotoError) return error.problem;
    throw error;
  }
  return undefined;
};

test('broken and hostile files are refused', async () => {
  const jpeg = await (await pixels(64, 40)).jpeg().toBuffer();
  const webp = await (await pixels(64, 40)).webp().toBuffer();
  const sizeLies = Buffer.from(webp);
  sizeLies.writeUInt32LE(0xffffffff, 4);
  const blockLies = Buffer.from(webp);
  blockLies.writeUInt32LE(0xfffffff0, 16);
  const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
  const scan = jpegBlock(0xda, '\x01\x01\0\0\x3f\0');
  const damaged: Record<string, Buffer> = {
    'only the start': Buffer.from([0xff, 0xd8, 0xff]),
    'ends inside the picture': jpeg.subarray(0, -400),
    'end marker missing': jpeg.subarray(0, -2),
    'no picture': Buffer.concat([start, Buffer.from([0xff, 0xd9])]),
    'block longer than the file': Buffer.concat([
      start,
      Buffer.from([0xff, 0xe1, 0xff, 0xff]),
      jpeg.subarray(2),
    ]),
    'block of size 0': Buffer.concat([start, Buffer.from([0xff, 0xe1, 0, 0]), jpeg.subarray(2)]),
    'bytes between blocks': Buffer.concat([
      start,
      jpegBlock(0xfe, 'x'),
      Buffer.from('SECRET'),
      jpeg.subarray(2),
    ]),
    'two pictures in one': Buffer.concat([
      jpeg.subarray(0, frame),
      jpeg.subarray(frame, frame + 19),
      jpeg.subarray(frame),
    ]),
    '31 scans': Buffer.concat([
      jpeg.subarray(0, -2),
      ...Array.from({ length: 30 }, () => scan),
      Buffer.from([0xff, 0xd9]),
    ]),
    'WebP size lies': sizeLies,
    'WebP block size lies': blockLies,
    'WebP cut off': webp.subarray(0, -10),
    'WebP without a picture': webpOf(webpBlock('EXIF', phoneExif(1))),
    'WebP header only': Buffer.from('RIFF\x04\0\0\0WEBP', 'latin1'),
    'WebP with thousands of blocks': webpOf(
      Buffer.alloc(80_000, 'ZZZZ\0\0\0\0'),
      webp.subarray(12),
    ),
  };
  const accepted = Object.entries(damaged).filter(([, file]) => problem(file) !== 'damaged');
  expect(accepted.map(([name]) => name)).toEqual([]);
  expect(() =>
    barePhotoFile(
      webpOf(
        webpBlock('VP8X', Buffer.from('\x02\0\0\0\x3f\0\0\x27\0\0', 'latin1')),
        webpBlock('ANIM', '\0\0\0\0\0\0'),
      ),
    ),
  ).toThrow('photo refused: animated');
  for (const other of [
    Buffer.alloc(0),
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    Buffer.from('<svg/>'),
    Buffer.from('RIFF'),
  ])
    expect(() => barePhotoFile(other)).toThrow('photo refused: unsupported_type');
});

test('a file with thousands of empty tables or comments', async () => {
  const jpeg = await (await pixels(64, 40)).jpeg().toBuffer();
  const many = (marker: number) =>
    Buffer.concat([start, Buffer.alloc(8000, Buffer.from([0xff, marker, 0, 2])), jpeg.subarray(2)]);
  expect(problem(many(0xdb))).toBe('damaged');
  expect(barePhotoFile(many(0xfe)).file.equals(barePhotoFile(jpeg).file)).toBe(true);
});
