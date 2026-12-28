// A camera that shows drawn slabs, for the browser tests of scan and photos.
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Page } from '@playwright/test';
import bwipjs from 'bwip-js/node';
import sharp from 'sharp';

import {
  code,
  photograph,
  psaLabel,
  type Shape,
  slab,
  toJpeg,
} from '../../worker/test/slab/draw.ts';

/** What the camera sees when somebody holds the phone over a slab: 1,080 x 1,920. */
export async function pictureOf(
  shapes: readonly Shape[],
  { table = 0x4a5a6a } = {},
): Promise<Buffer> {
  return toJpeg(await photograph(shapes, { table, width: 1_080, height: 1_920, grain: 4 }));
}
/** Grey enough that nobody takes it for a lamp that shines on the label. */
const PAPER = 0xe4e4de;
const onPaper = (label: readonly Shape[]): Shape[] =>
  label.map((shape) => (shape.colour === 0xffffff ? { ...shape, colour: PAPER } : shape));
/** Where the slab begins, from above. */
const TOP = { photo: 290, code: 780 };
/**
 * photo: in the middle of the picture, a little smaller than the frame. code: with its label in the middle, as somebody
 * holds the phone who wants to scan it.
 */
export const slabInView = (label: Shape[], where: keyof typeof TOP = 'photo'): Shape[] =>
  slab(135, TOP[where], [
    { x: 0, y: 0, width: 670, height: 200, colour: PAPER },
    ...onPaper(label),
  ]);
export const psaInView = (certNumber: string): Shape[] => slabInView(psaLabel(certNumber));
export const labelInView = (certNumber: string): Shape[] =>
  slabInView(psaLabel(certNumber), 'code');
/**
 * The same as psaInView() and labelInView(), for many slabs. Only their labels differ, and a whole picture takes a quarter
 * of a second to draw.
 */
export async function picturesOfPsa(
  certNumbers: readonly string[],
): Promise<Record<keyof typeof TOP, Buffer>[]> {
  const [photo, scan] = [await pictureOf(slabInView([])), await pictureOf(slabInView([], 'code'))];
  return Promise.all(
    certNumbers.map(async (certNumber) => {
      const size = { table: PAPER, width: 670, height: 200, grain: 4 };
      const input = await toJpeg(await photograph(onPaper(psaLabel(certNumber)), size));
      const onto = (picture: Buffer, top: number) =>
        sharp(picture)
          .composite([{ input, left: 205, top: top + 60 }])
          .jpeg({ quality: 90 })
          .toBuffer();
      return { photo: await onto(photo, TOP.photo), code: await onto(scan, TOP.code) };
    }),
  );
}
/** An older label: only a bare number in a barcode. */
export const barcodeInView = (text: string): Shape[] =>
  slabInView(code({ type: 'code128', text, x: 40, y: 20, module: 4 }), 'code');

/** The side of a sealed box with its barcode, 12 digits. */
export function boxInView(upc: string): Shape[] {
  const [raw] = bwipjs.raw({ bcid: 'upca', text: upc });
  if (raw === undefined || !('sbs' in raw)) throw new Error('No barcode');
  const [module, top, height] = [6, 820, 260];
  let x = 200 + 12 * module; // white space, which every reader needs
  const bars: Shape[] = [];
  for (const [index, width] of raw.sbs.entries()) {
    if (index % 2 === 0) bars.push({ x, y: top, width: width * module, height, colour: 0x101010 });
    x += width * module;
  }
  return [
    { x: 60, y: 500, width: 960, height: 900, colour: 0x7a2230 },
    { x: 200, y: top - 40, width: x - 200 + 12 * module, height: height + 80, colour: PAPER },
    ...bars,
  ];
}

const FPS = 30;

/**
 * A video for the camera that Chromium pretends to have: a hand that lays one slab after the other in front of the phone,
 * without an end. Gives the file.
 */
export async function filmSlabs(certNumbers: readonly string[]): Promise<string> {
  const size = { width: 720, height: 1_280 };
  const frames: Buffer[] = [];
  const table = await sharp({ create: { ...size, channels: 3, background: '#4a5a6a' } })
    .jpeg()
    .toBuffer();
  for (const certNumber of certNumbers) {
    for (let count = 0; count < FPS * 0.4; count += 1) frames.push(table);
    const whole = sharp(await pictureOf(labelInView(certNumber)));
    // Nobody holds a phone still.
    const near = await Promise.all(
      [0, 1, 2, 3, 4, 5].map((shake) =>
        whole
          .clone()
          .extract({ left: 20 + shake * 3, top: 40 + shake * 4, width: 1_020, height: 1_813 })
          .resize(size)
          .jpeg({ quality: 82 })
          .toBuffer(),
      ),
    );
    for (let count = 0; count < FPS * 1.2; count += 1) {
      const [frame] = near.slice(Math.floor(count / 3) % near.length);
      if (frame) frames.push(frame);
    }
  }
  const file = join(await mkdtemp(join(tmpdir(), 'camera-')), 'slabs.mjpeg');
  await writeFile(file, Buffer.concat(frames));
  return file;
}
/** What holdCamera() puts on the page. */
interface PageCamera {
  asked: number;
  tracks: MediaStreamTrack[];
  refusal: string | undefined;
  picture: ImageBitmap | undefined;
  set: MediaTrackConstraintSet;
  /** Every text that the reader has given to the page, and when. */
  read: string[];
  readAt: number[];
  /** The readers that run now. */
  readers: number;
}
type WithCamera = typeof globalThis & { testCamera: PageCamera };

/** A camera whose picture a test decides about. */
export interface TestCamera {
  /** Nothing but the table without a picture. Waits until it is on the page, or for as many pictures as `frames` says. */
  show: (picture?: Buffer, frames?: number) => Promise<void>;
  /** From now on the browser gives this mistake instead of a picture. undefined: it works again. */
  refuse: (name: string | undefined) => Promise<void>;
  /** How often the app has asked for the camera, and the states of all that it got. */
  tracks: () => Promise<{ asked: number; states: MediaStreamTrackState[] }>;
  /** The phone takes the camera away. */
  lose: () => Promise<void>;
  /** Somebody calls, and the picture of the camera stands still. */
  mute: () => Promise<void>;
  /** The light and the zoom that were set last. */
  settings: () => Promise<object>;
  read: () => Promise<string[]>;
  /** For how long the reader has had pictures since then, one like the other. Breaks between them hardly count. */
  readSince: (moment: number) => Promise<number>;
  readers: () => Promise<number>;
}

/** Call it before the page is opened. `capabilities`: what this camera can do, such as { torch: true }. */
export async function holdCamera(page: Page, capabilities: object = {}): Promise<TestCamera> {
  await page.addInitScript((can) => {
    const camera: PageCamera = {
      asked: 0,
      tracks: [],
      refusal: undefined,
      picture: undefined,
      set: {},
      read: [],
      readAt: [],
      readers: 0,
    };
    Object.assign(globalThis, { testCamera: camera });
    // Whatever a test looks up on the page counts as a tap there.
    Object.defineProperty(navigator, 'userActivation', { value: { isActive: false } });
    const TheWorker = Worker;
    globalThis.Worker = class extends TheWorker {
      constructor(...how: ConstructorParameters<typeof Worker>) {
        super(...how);
        camera.readers += 1;
        this.addEventListener('message', ({ data }: MessageEvent<{ output?: unknown }>) => {
          if (!Array.isArray(data.output)) return;
          camera.read.push(JSON.stringify(data.output));
          camera.readAt.push(Date.now());
        });
      }
      override terminate(): void {
        super.terminate();
        camera.readers -= 1;
      }
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        camera.asked += 1;
        if (camera.refusal !== undefined) throw new DOMException('Refused', camera.refusal);
        const canvas = document.createElement('canvas');
        [canvas.width, canvas.height] = [1_080, 1_920];
        const context = canvas.getContext('2d');
        let count = 0;
        const paint = () => {
          count += 1;
          if (context === null) return;
          context.fillStyle = '#4a5a6a';
          context.fillRect(0, 0, canvas.width, canvas.height);
          if (camera.picture) context.drawImage(camera.picture, 0, 0);
          context.fillRect(0, 0, 1 + (count % 2), 1); // or there would be no next picture
        };
        paint();
        const timer = setInterval(paint, 33);
        const stream = canvas.captureStream(30);
        for (const track of stream.getTracks()) {
          const stop = track.stop.bind(track);
          track.stop = () => {
            clearInterval(timer);
            stop();
          };
          track.getCapabilities = () => can;
          track.applyConstraints = async (wanted) => {
            Object.assign(camera.set, wanted?.advanced?.[0]);
          };
          camera.tracks.push(track);
        }
        return stream;
      },
    });
  }, capabilities);
  return {
    show: (picture, frames = 6) =>
      page.evaluate(
        async ([text, most]) => {
          const { testCamera } = globalThis as WithCamera;
          const bytes = Uint8Array.from(atob(text ?? ''), (letter) => letter.codePointAt(0) ?? 0);
          testCamera.picture =
            text === undefined
              ? undefined
              : await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
          // Some pictures from before are still on their way.
          const video = [...document.querySelectorAll('video')].at(-1);
          for (let count = 0; video && count < most; count += 1) {
            await new Promise((resolve) => video.requestVideoFrameCallback(resolve));
          }
        },
        [picture?.toString('base64'), frames] as const,
      ),
    refuse: (name) =>
      page.evaluate((refusal) => {
        (globalThis as WithCamera).testCamera.refusal = refusal;
      }, name),
    tracks: () =>
      page.evaluate(() => {
        const { asked, tracks } = (globalThis as WithCamera).testCamera;
        return { asked, states: tracks.map(({ readyState }) => readyState) };
      }),
    lose: () =>
      page.evaluate(() => {
        // Only the browser itself can say it. stop() says nothing to the page.
        for (const track of (globalThis as WithCamera).testCamera.tracks) {
          track.dispatchEvent(new Event('ended'));
        }
      }),
    mute: () =>
      page.evaluate(() => {
        for (const track of (globalThis as WithCamera).testCamera.tracks) {
          Object.defineProperty(track, 'muted', { value: true });
          track.dispatchEvent(new Event('mute'));
        }
      }),
    settings: () => page.evaluate(() => (globalThis as WithCamera).testCamera.set),
    read: () => page.evaluate(() => (globalThis as WithCamera).testCamera.read),
    readSince: (moment) =>
      page.evaluate((from) => {
        const times = (globalThis as WithCamera).testCamera.readAt.filter((at) => at >= from);
        return times.reduce(
          (sum, at, index) => sum + Math.min(200, at - (times[index - 1] ?? at)),
          0,
        );
      }, moment),
    readers: () => page.evaluate(() => (globalThis as WithCamera).testCamera.readers),
  };
}

/** The app is put away, or comes back. The browser of a test is always in view. */
export const putAway = (page: Page, isAway: boolean) =>
  page.evaluate(
    (state) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    },
    isAway ? 'hidden' : 'visible',
  );
