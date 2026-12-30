import sharp from 'sharp';
import { expect, it } from 'vitest';

import { jpegBlock, phoneExif } from '../../worker/test/photo-fixtures.ts';
import { readExposure } from '../src/capture/exposure.ts';

const picture = () =>
  sharp({ create: { width: 40, height: 60, channels: 3, background: '#808080' } });
const read = (file: Uint8Array) => readExposure(new Blob([new Uint8Array(file)]));

type Entry = [tag: number, type: 3 | 4 | 5, ...value: number[]];
/** The block of a camera with these entries, in one of the two orders of bytes. */
function block(entries: readonly Entry[], isLittle: boolean): Buffer {
  const out = Buffer.alloc(400);
  const short = (value: number, at: number) =>
    isLittle ? out.writeUInt16LE(value, at) : out.writeUInt16BE(value, at);
  const long = (value: number, at: number) =>
    isLittle ? out.writeUInt32LE(value, at) : out.writeUInt32BE(value, at);
  out.write(isLittle ? 'II' : 'MM', 'latin1');
  short(42, 2);
  long(8, 4);
  short(1, 8);
  short(0x87_69, 10);
  short(4, 12);
  long(1, 14);
  long(30, 18);
  short(entries.length, 30);
  for (const [index, [tag, type, ...value]] of entries.entries()) {
    const at = 32 + index * 12;
    short(tag, at);
    short(type, at + 2);
    long(1, at + 4);
    if (type === 3) short(value[0] ?? 0, at + 8);
    if (type === 4) long(value[0] ?? 0, at + 8);
    if (type === 5) {
      const far = value.length > 1 ? 200 + index * 8 : (value[0] ?? 0);
      long(far, at + 8);
      if (value.length > 1) for (const [i, one] of value.entries()) long(one, far + i * 4);
    }
  }
  return Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), out]);
}
async function withBlock(exif: Buffer, before: Buffer[] = []): Promise<Buffer> {
  const file = await picture().jpeg().toBuffer();
  return Buffer.concat([file.subarray(0, 2), ...before, jpegBlock(0xe1, exif), file.subarray(2)]);
}

it('reads how much light the camera had, in both orders of bytes', async () => {
  const entries: Entry[] = [
    [0x82_9a, 5, 1, 24],
    [0x82_9d, 5, 178, 100],
    [0x88_27, 3, 2_500],
  ];
  for (const isLittle of [true, false]) {
    const xmp = jpegBlock(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x/>'); // it has the same kind of block
    expect(await read(await withBlock(block(entries, isLittle), [xmp]))).toEqual({
      seconds: 1 / 24,
      aperture: 1.78,
      iso: 2_500,
    });
  }
  // As another program writes it.
  const numbers = { ExposureTime: '1/30', FNumber: '18/10', ISOSpeedRatings: '1600' };
  const file = await picture().withExif({ IFD2: numbers }).jpeg().toBuffer();
  expect(await read(file)).toEqual({ seconds: 1 / 30, aperture: 1.8, iso: 1_600 });
});

it('leaves out what is missing or wrong, and takes the rest', async () => {
  const some: Entry[] = [
    [0x82_9a, 5, 1, 0], // divided by nothing
    [0x82_9d, 5, 60_000], // behind the end
    [0x88_27, 4, 800],
  ];
  expect(await read(await withBlock(block(some, true)))).toEqual({ iso: 800 });
  expect(await read(await withBlock(block([[0x88_27, 3, 0]], false)))).toBeUndefined();
  const phone = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), phoneExif(6)]);
  expect(await read(await withBlock(phone))).toBeUndefined();
});

it('says nothing about a file that is broken or no photo, and never fails', async () => {
  expect(await read(await picture().jpeg().toBuffer())).toBeUndefined();
  expect(await read(await picture().png().toBuffer())).toBeUndefined();
  for (const text of ['', 'a', '%PDF-1.7 a bill']) {
    expect(await read(Buffer.from(text))).toBeUndefined();
  }
  const whole = await withBlock(block([[0x88_27, 3, 800]], true));
  let seed = 1;
  for (let length = 0; length < 460; length += 1) {
    await read(whole.subarray(0, length));
    const broken = Buffer.from(whole);
    for (let change = 0; change < 6; change += 1) {
      seed = (seed * 48_271) % 2_147_483_647;
      broken[2 + (seed % 440)] = seed >> 8;
    }
    await read(broken);
  }
  const gone = { slice: () => ({ arrayBuffer: () => Promise.reject(new Error('Gone')) }) };
  expect(await readExposure(gone as unknown as Blob)).toBeUndefined();
});
