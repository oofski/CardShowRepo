import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';

import type { Raster } from './geometry.ts';

export interface Area {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface Code {
  /** The name that BarcodeDetector uses in browsers, so that phone and server speak of the same. */
  format: string;
  text: string;
  /** The middle of the code, as a share of the width and height of the whole picture. */
  x: number;
  y: number;
}
/** What is done to a copy of the picture before reading. The copy is never stored. */
export interface Preparation {
  scale: number;
  /** Radius (sigma) of the sharpening, in enlarged pixels. 0 = none. */
  sharpen: number;
}

/** What slabs have on them. */
const FORMATS = {
  QRCode: 'qr_code',
  Code128: 'code_128',
  Code39: 'code_39',
  ITF: 'itf',
} as const;
const OPTIONS: ReaderOptions = {
  formats: Object.keys(FORMATS) as (keyof typeof FORMATS)[],
  maxNumberOfSymbols: 10,
  textMode: 'Plain',
};

let reader: Promise<unknown> | undefined;
/** Left to itself, the library downloads its wasm file from jsdelivr.net. */
async function startReader(): Promise<void> {
  const file = await readFile(new URL(import.meta.resolve('zxing-wasm/reader/zxing_reader.wasm')));
  const wasmBinary = new Uint8Array(file).buffer;
  await prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
}

export async function readCodes(
  picture: Raster,
  preparation: Preparation = { scale: 1, sharpen: 0 },
  area: Area = { left: 0, top: 0, width: picture.width, height: picture.height },
): Promise<Code[]> {
  await (reader ??= startReader());
  const { grey, width, height } = await prepare(picture, area, preparation);
  // The library only takes RGBA.
  const rgba = new Uint32Array(grey.length);
  for (let i = 0; i < rgba.length; i++) rgba[i] = ((grey[i] ?? 0) * 0x010101 + 0xff000000) >>> 0;
  const image = { data: new Uint8ClampedArray(rgba.buffer), width, height, colorSpace: 'srgb' };
  const found = await readBarcodes(image as Parameters<typeof readBarcodes>[0], OPTIONS);
  return found.flatMap((code) => {
    const format = Object.entries(FORMATS).find(([name]) => name === code.format)?.[1];
    if (format === undefined || !code.isValid) return [];
    const { topLeft, topRight, bottomRight, bottomLeft } = code.position;
    const middle = (axis: 'x' | 'y') =>
      (topLeft[axis] + topRight[axis] + bottomRight[axis] + bottomLeft[axis]) / 4;
    const x = (area.left + (middle('x') / width) * area.width) / picture.width;
    const y = (area.top + (middle('y') / height) * area.height) / picture.height;
    return [{ format, text: code.text, x, y }];
  });
}

/** Cuts out the area in grey, enlarges it and sharpens the edges that lens blur has softened. */
async function prepare({ data, width, channels }: Raster, area: Area, how: Preparation) {
  const cut = new Uint8Array(area.width * area.height);
  for (let y = 0, to = 0; y < area.height; y++) {
    let from = ((area.top + y) * width + area.left) * channels;
    for (let x = 0; x < area.width; x++, to++, from += channels) {
      cut[to] = ((data[from] ?? 0) + 2 * (data[from + 1] ?? 0) + (data[from + 2] ?? 0)) >> 2;
    }
  }
  if (how.scale === 1 && how.sharpen === 0)
    return { grey: cut, width: area.width, height: area.height };

  const size = {
    width: Math.round(area.width * how.scale),
    height: Math.round(area.height * how.scale),
  };
  const grey = await sharp(cut, { raw: { width: area.width, height: area.height, channels: 1 } })
    .resize({ ...size, fit: 'fill', kernel: 'cubic' })
    .extractChannel(0)
    .raw()
    .toBuffer();
  if (how.sharpen === 0) return { grey, ...size };
  const soft = await sharp(grey, { raw: { ...size, channels: 1 } })
    .blur(how.sharpen)
    .extractChannel(0)
    .raw()
    .toBuffer();
  const sharpened = new Uint8ClampedArray(grey.length);
  for (let i = 0; i < grey.length; i++) sharpened[i] = 4 * (grey[i] ?? 0) - 3 * (soft[i] ?? 0);
  return { grey: sharpened, ...size };
}
