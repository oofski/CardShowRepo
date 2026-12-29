import type { Corners, PhotoWarning } from '@app/domain';
import {
  findOutline,
  findSlab,
  measure,
  measureGlare,
  type Raster,
  type Shape,
  slabWidth,
  SMALL_SIDE,
  warningsFor,
  warp,
} from '@app/slab';
import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';

import { within } from '../within.ts';
import type { Code } from './accept.ts';
import type { Look } from './hints.ts';
import { FULL, LINES, LOOK_SIDE, READER_MS } from './settings.ts';

// Everything that takes long, away from the page: reading codes and looking for a slab. reader.ts talks to it.

/** What was found in a photo of a slab. */
export interface Checked {
  corners: Corners | undefined;
  /** Whether all is well without anybody looking at it. */
  isSure: boolean;
  /** Reasons to take the photo again. */
  warnings: PhotoWarning[];
  /** Undefined when nothing could read them. */
  codes: Code[] | undefined;
}
export interface Jobs {
  /** The codes in a picture of the camera, which is made `width` pixels wide for it. */
  read: { input: { picture: ImageBitmap; what: 'slab' | 'box'; width: number }; output: Code[] };
  look: { input: { picture: ImageBitmap }; output: Look };
  check: { input: { picture: ImageBitmap; shape: Shape }; output: Checked };
}
export type Job = { [K in keyof Jobs]: { id: number; job: K } & Jobs[K]['input'] }[keyof Jobs];
/** `problem`: the name of a mistake, and never its words. */
export type Done =
  | { id: number; output: Jobs[keyof Jobs]['output'] }
  | { id: number; problem: string };

/** Ours, next to the app. Left to itself the library loads it from jsdelivr.net. */
const file = new URL('zxing-wasm/reader/zxing_reader.wasm', import.meta.url);
let reader: Promise<unknown> | undefined;
async function startReader(): Promise<void> {
  reader ??= prepareZXingModule({
    overrides: { locateFile: () => file.href },
    fireImmediately: true,
  });
  try {
    await reader;
  } catch (error) {
    reader = undefined; // no connection. The next picture asks for it again
    throw error;
  }
}

const FORMATS = {
  slab: ['QRCode', 'Code128', 'ITF', 'Code39'],
  box: ['UPCA', 'EAN13', 'UPCE', 'EAN8', 'ITF'],
} satisfies Record<string, ReaderOptions['formats']>;

async function readCodes(pixels: ImageData, what: keyof typeof FORMATS): Promise<Code[]> {
  await startReader();
  const found = await readBarcodes(pixels, {
    formats: FORMATS[what],
    maxNumberOfSymbols: 4,
    textMode: 'Plain',
    tryInvert: false,
    minLineCount: LINES[what],
  });
  return found.filter(({ isValid }) => isValid).map(({ format, text }) => ({ format, text }));
}

function draw(picture: ImageBitmap, width: number): ImageData {
  const height = Math.round((picture.height * width) / picture.width);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (context === null) throw new Error('No canvas');
  context.imageSmoothingQuality = 'high';
  context.drawImage(picture, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

/** Without the fourth channel, which our own code does not know. */
function withoutAlpha({ data, width, height }: ImageData): Raster {
  const raster = new Uint8Array(width * height * 3);
  for (let from = 0, to = 0; from < data.length; from += 4, to += 3) {
    raster[to] = data[from] ?? 0;
    raster[to + 1] = data[from + 1] ?? 0;
    raster[to + 2] = data[from + 2] ?? 0;
  }
  return { data: raster, width, height, channels: 3 };
}
const smallOf = (picture: ImageBitmap) =>
  withoutAlpha(
    draw(
      picture,
      Math.round((SMALL_SIDE * picture.width) / Math.max(picture.width, picture.height)),
    ),
  );

/** So large is the straight slab on which the phone looks at the label. */
const PLATE = { width: 600, height: 990 };

function look(picture: ImageBitmap): Look {
  const small = smallOf(picture);
  const corners = findOutline(small)?.corners;
  if (corners === undefined) return { hasSlab: false, glare: 0, sharpness: 0 };
  const long = Math.max(picture.width, picture.height);
  const large = withoutAlpha(
    draw(picture, Math.round(picture.width * Math.min(1, LOOK_SIDE / long))),
  );
  const scale = large.width / small.width;
  const [a, b, c, d] = corners.map(([x, y]) => [x * scale, y * scale] as const);
  const plate = warp(
    large,
    [a, b, c, d] as unknown as Corners, // it still has four
    PLATE.width,
    PLATE.height,
  );
  return { hasSlab: true, glare: measureGlare(plate).label, sharpness: sharpnessOf(plate) };
}

/** How hard the edges of the print on the label are, whatever its contrast. A blurred label has 0.12 and less. */
function sharpnessOf({ data, width }: Raster): number {
  const grey = (x: number, y: number) => {
    const at = (y * width + x) * 3;
    return ((data[at] ?? 0) + 2 * (data[at + 1] ?? 0) + (data[at + 2] ?? 0)) / 4;
  };
  let [count, edges, edges2, light, light2] = [0, 0, 0, 0, 0];
  for (let y = 36; y < 172; y += 1) {
    for (let x = 55; x < 545; x += 1) {
      const here = grey(x, y);
      const edge = 4 * here - grey(x - 1, y) - grey(x + 1, y) - grey(x, y - 1) - grey(x, y + 1);
      count += 1;
      edges += edge;
      edges2 += edge * edge;
      light += here;
      light2 += here * here;
    }
  }
  const spread = (sum: number, squares: number) => squares / count - (sum / count) ** 2;
  const contrast = spread(light, light2);
  return contrast < 1 ? 0 : spread(edges, edges2) / contrast;
}

/** Narrower than this in a photo, the small print of a card cannot be read. */
const SMALL_CARD = 450;

/** A card without a case has no code to read and no label to measure. */
function checkCard(picture: ImageBitmap): Checked {
  const found = findSlab(withoutAlpha(draw(picture, picture.width)), smallOf(picture), 'card');
  const isSmall = found !== undefined && slabWidth(found.corners) < SMALL_CARD;
  return {
    corners: found?.corners,
    isSure: found?.isSure ?? false,
    warnings: isSmall ? ['too_small'] : [],
    codes: undefined,
  };
}

async function check(picture: ImageBitmap): Promise<Checked> {
  const pixels = draw(picture, picture.width);
  // The photo is of use without it, too, but somebody has to see whether it is the right slab.
  const codes = await within(READER_MS, startReader())
    .then(() => readCodes(pixels, 'slab'))
    .catch(() => undefined);
  const photo = withoutAlpha(pixels);
  const found = findSlab(photo, smallOf(picture));
  if (found === undefined) return { corners: undefined, isSure: false, warnings: [], codes };
  const { corners, isSure } = found;
  const measured = measure(warp(photo, corners, 1_200, 1_980), corners);
  // It fills the photo already, so nobody can come closer. The camera of this phone has no more pixels.
  const isFull = measured.width > FULL * photo.width;
  const warnings = warningsFor(measured).filter((one) => one !== 'too_small' || !isFull);
  return { corners, isSure: isSure && codes !== undefined, warnings, codes };
}

function run(job: Job): Promise<Jobs[keyof Jobs]['output']> | Look | Checked {
  if (job.job === 'read') return readCodes(draw(job.picture, job.width), job.what);
  if (job.job === 'look') return look(job.picture);
  return job.shape === 'card' ? checkCard(job.picture) : check(job.picture);
}

addEventListener('message', ({ data: job }: MessageEvent<Job>) => {
  const answer = (done: Done) => {
    job.picture.close();
    postMessage(done);
  };
  (async () => run(job))().then(
    (output) => answer({ id: job.id, output }),
    (error: unknown) => answer({ id: job.id, problem: error instanceof Error ? error.name : '' }),
  );
});
