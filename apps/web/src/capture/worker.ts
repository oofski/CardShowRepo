import { type Corners, DEFAULT_STUDIO_SETTINGS, type PhotoWarning } from '@app/domain';
import {
  checkLight,
  type FillProblem,
  fillSpots,
  findOutline,
  findSlab,
  findSpots,
  type LightCheck,
  measure,
  measureGlare,
  present,
  type Raster,
  readGrid,
  scaleCorners,
  type Shape,
  slabWidth,
  cardWidth,
  SMALL_CARD,
  SMALL_SIDE,
  STAGE,
  straighten,
  warningsFor,
  warp,
} from '@app/slab';
import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';

import { within } from '../within.ts';
import type { Code } from './accept.ts';
import type { Exposure } from './exposure.ts';
import type { Look } from './hints.ts';
import { FULL, LINES, LOOK_SIDE, MOST_BYTES, QUALITIES, READER_MS } from './settings.ts';
import type { Shrunk } from './shrink.ts';

// Everything that takes long, away from the page: reading codes and looking for a slab. reader.ts talks to it.

/** What was found in a photo of a slab. */
export interface Checked {
  corners: Corners | undefined;
  /** Whether all is well without anybody looking at it. */
  isSure: boolean;
  /** Reasons to take the photo again. */
  warnings: PhotoWarning[];
  /** Whether it is too dark, or has a shadow on it. */
  light: LightCheck;
  /** Undefined when nothing could read them. */
  codes: Code[] | undefined;
}
/** Where a light covers a part of the card, as a share of its width and of its height. The largest first. */
export interface CoveredPlace {
  x: number;
  y: number;
}
/** The finished picture, as the server will make it. */
export interface Finished {
  picture: ImageBitmap;
  covered: CoveredPlace[];
}
/** The first photo with what the second one shows under the light, or why that did not work. */
export type Mended =
  /** `light`: of the photo that goes out now. */
  | { photo: Shrunk; covered: CoveredPlace[]; light: LightCheck }
  /** `light`: of the second one, because that can be the reason. */
  | { problem: FillProblem | 'no_card'; light: LightCheck };
export interface Jobs {
  /** The codes in a picture of the camera, which is made `width` pixels wide for it. */
  read: { input: { picture: ImageBitmap; what: 'slab' | 'box'; width: number }; output: Code[] };
  look: { input: { picture: ImageBitmap }; output: Look };
  check: {
    input: { picture: ImageBitmap; shape: Shape; exposure?: Exposure | undefined };
    output: Checked;
  };
  /** For a photo that needs no more than that, and for corners that a person has set. */
  light: {
    input: {
      picture: ImageBitmap;
      corners?: Corners | undefined;
      shape: Shape;
      exposure?: Exposure | undefined;
    };
    output: LightCheck;
  };
  /** `width`: of the picture on the screen, in its own pixels. */
  finish: {
    input: { picture: ImageBitmap; corners: Corners; shape: Shape; width: number };
    output: Finished;
  };
  mend: {
    input: {
      picture: ImageBitmap;
      corners: Corners;
      exposure?: Exposure | undefined;
      second: ImageBitmap;
      secondExposure?: Exposure | undefined;
    };
    output: Mended;
  };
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

/** A card without a case has no code to read and no label to measure. */
function checkCard({ picture, exposure }: Jobs['check']['input']): Checked {
  const photo = withoutAlpha(draw(picture, picture.width));
  const found = findSlab(photo, smallOf(picture), 'card');
  const isSmall = found !== undefined && cardWidth(found.corners) < SMALL_CARD;
  return {
    corners: found?.corners,
    isSure: found?.isSure ?? false,
    warnings: isSmall ? ['too_small'] : [],
    light: checkLight(photo, found?.corners, 'card', exposure),
    codes: undefined,
  };
}

async function check({ picture, exposure }: Jobs['check']['input']): Promise<Checked> {
  const pixels = draw(picture, picture.width);
  // The photo is of use without it, too, but somebody has to see whether it is the right slab.
  const codes = await within(READER_MS, startReader())
    .then(() => readCodes(pixels, 'slab'))
    .catch(() => undefined);
  const photo = withoutAlpha(pixels);
  const found = findSlab(photo, smallOf(picture));
  const light = checkLight(photo, found?.corners, 'slab', exposure);
  if (found === undefined) return { corners: undefined, isSure: false, warnings: [], light, codes };
  const { corners, isSure } = found;
  const measured = measure(warp(photo, corners, 1_200, 1_980), corners);
  // It fills the photo already, so nobody can come closer. The camera of this phone has no more pixels.
  const isFull = measured.width > FULL * photo.width;
  const warnings = warningsFor(measured).filter((one) => one !== 'too_small' || !isFull);
  return { corners, isSure: isSure && codes !== undefined, warnings, light, codes };
}

function onCanvas({ data, width, height }: Raster): OffscreenCanvas {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('No canvas');
  const pixels = context.createImageData(width, height);
  for (let from = 0, to = 0; from < data.length; from += 3, to += 4) {
    pixels.data[to] = data[from] ?? 0;
    pixels.data[to + 1] = data[from + 1] ?? 0;
    pixels.data[to + 2] = data[from + 2] ?? 0;
    pixels.data[to + 3] = 255;
  }
  context.putImageData(pixels, 0, 0);
  return canvas;
}

const placesOf = (spots: readonly CoveredPlace[]): CoveredPlace[] =>
  spots.map(({ x, y }) => ({ x, y }));

/** The same code as on the server, only smaller. So nobody sees another picture later than they have agreed to. */
function finish({ picture, corners, shape, width }: Jobs['finish']['input']): Finished {
  const scale = width / STAGE.width;
  // Of a photo of 12 million pixels only as many as the screen can show.
  const across = shape === 'card' ? cardWidth(corners) : slabWidth(corners);
  const share = Math.min(1, (1.3 * width) / across);
  const photo = withoutAlpha(draw(picture, Math.round(picture.width * share)));
  const plate = straighten(photo, scaleCorners(corners, picture, photo), shape, scale);
  const made = onCanvas(present(plate, DEFAULT_STUDIO_SETTINGS, shape, scale));
  return { picture: made.transferToImageBitmap(), covered: placesOf(findSpots(readGrid(plate))) };
}

/** Fills what a light covers with what a second photo of the same side shows there. All else stays as it was. */
async function mend({
  picture,
  corners,
  exposure,
  second,
  secondExposure,
}: Jobs['mend']['input']): Promise<Mended> {
  const other = withoutAlpha(draw(second, second.width));
  const found = findSlab(other, smallOf(second), 'card');
  const refuse = (problem: FillProblem | 'no_card'): Mended => ({
    problem,
    light: checkLight(other, found?.corners, 'card', secondExposure),
  });
  if (found === undefined) return refuse('no_card');
  const first = withoutAlpha(draw(picture, picture.width));
  const filled = fillSpots(first, corners, other, found.corners);
  if ('problem' in filled) return refuse(filled.problem);
  const { width, height } = filled.photo;
  return {
    photo: { file: await toJpeg(onCanvas(filled.photo)), width, height },
    covered: placesOf(filled.left),
    light: checkLight(filled.photo, corners, 'card', exposure),
  };
}

/** Always of the same size, because the corners are in its pixels. */
async function toJpeg(canvas: OffscreenCanvas): Promise<Blob> {
  let file: Blob | undefined;
  for (const quality of QUALITIES) {
    file = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    if (file.size <= MOST_BYTES) break;
  }
  if (file === undefined) throw new Error('No picture');
  return file;
}

function run(job: Job): Promise<Jobs[keyof Jobs]['output']> | Jobs[keyof Jobs]['output'] {
  if (job.job === 'read') return readCodes(draw(job.picture, job.width), job.what);
  if (job.job === 'look') return look(job.picture);
  if (job.job === 'finish') return finish(job);
  if (job.job === 'mend') return mend(job);
  if (job.job === 'light') {
    const { picture, corners, shape, exposure } = job;
    return checkLight(withoutAlpha(draw(picture, picture.width)), corners, shape, exposure);
  }
  return job.shape === 'card' ? checkCard(job) : check(job);
}

addEventListener('message', ({ data: job }: MessageEvent<Job>) => {
  const answer = (done: Done) => {
    job.picture.close();
    if (job.job === 'mend') job.second.close();
    const made = 'output' in done && 'picture' in done.output ? [done.output.picture] : [];
    postMessage(done, { transfer: made });
  };
  (async () => run(job))().then(
    (output) => answer({ id: job.id, output }),
    (error: unknown) => answer({ id: job.id, problem: error instanceof Error ? error.name : '' }),
  );
});
