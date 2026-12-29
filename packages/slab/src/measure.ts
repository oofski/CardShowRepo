/**
 * How good is this photo of a slab? All numbers are taken from the straightened slab, so that photos of different size
 * can be compared: 1200 x 1980, where 1 mm is about 15 pixels.
 */
import type { Corners, Point, PhotoWarning } from '@app/domain';

import type { Raster } from './geometry.ts';

/** Width of the slab in the photo, in pixels: the shortest side counts, because that is where detail is lost first. */
export function slabWidth([a, b, c, d]: Corners): number {
  const heightPerWidth = 1.65;
  const length = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  return Math.min(
    length(a, b),
    length(d, c),
    length(a, d) / heightPerWidth,
    length(b, c) / heightPerWidth,
  );
}

/** Pixels across the short side of a card, below which its small print cannot be read. */
export const SMALL_CARD = 450;

/** The short side of a card without a case, which can be upright or on its side. */
export function cardWidth([a, b, c, d]: Corners): number {
  const length = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const across = Math.min(length(a, b), length(d, c));
  const down = Math.min(length(a, d), length(b, c));
  return Math.min(across, down, Math.max(across, down) / 1.4);
}

const LIGHT = Float32Array.from({ length: 256 }, (_, v) =>
  v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4,
);
/** Part of the slab that holds the label: left, top, right, bottom. */
const LABEL = [0.09, 0.035, 0.91, 0.175] as const;
/** The extra blur of the test, in pixels. */
const TEST_BLUR = 3;
const KERNEL = (() => {
  const r = TEST_BLUR * 3;
  const raw = Array.from({ length: 2 * r + 1 }, (_, i) =>
    Math.exp(-((i - r) ** 2) / (2 * TEST_BLUR ** 2)),
  );
  const sum = raw.reduce((a, b) => a + b);
  return raw.map((v) => v / sum);
})();
/** Lines of pixels that are averaged before edges are looked for, because dim photos are noisy. */
const LINES = 7;
/** Even a badly blurred label gave 380 in each direction. One line right across the label gives 250. */
const MIN_EDGES = 320;
/** Beyond this nothing can be told apart any more. */
const MAX_BLUR = 8;

/**
 * Blur of the printed label as the width (sigma) of a bell curve, in pixels of the straightened slab. Lower is sharper.
 *
 * Every slab has a label with hard printed edges, so the picture on the card does not matter. Each edge is blurred once
 * more by a known amount. A sharp edge loses much of its slope and a blurred one little, whatever its contrast
 * (Zhuo and Sim 2011). Undefined when too few edges stand out from the noise: then nothing is known, and a photo must
 * not pass as sharp.
 *
 * It says nothing about the card below the label, and a phone that smooths noise away and sharpens looks better here
 * than its small print is.
 */
export function measureBlur(slab: Raster): number | undefined {
  const { data, width, height, channels } = slab;
  const [left, top, right, bottom] = LABEL.map((share, i) =>
    Math.round(share * (i % 2 ? height : width)),
  ) as [number, number, number, number];
  const w = right - left,
    h = bottom - top;
  const grey = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const at = ((y + top) * width + x + left) * channels;
      grey[y * w + x] =
        0.2126 * (LIGHT[data[at] ?? 0] ?? 0) +
        0.7152 * (LIGHT[data[at + 1] ?? 0] ?? 0) +
        0.0722 * (LIGHT[data[at + 2] ?? 0] ?? 0);
    }
  // A moving hand blurs one direction only. The worse one counts.
  const both = [edgeBlur(grey, w, h, 1, w), edgeBlur(grey, h, w, w, 1)].filter(
    (v) => v !== undefined,
  );
  return both.length === 0 ? undefined : Math.max(...both);
}

/** Looks at edges along lines of `length` pixels that are `next` apart in memory; `count` lines, `line` apart. */
function edgeBlur(
  grey: Float32Array,
  length: number,
  count: number,
  next: number,
  line: number,
): number | undefined {
  const r = KERNEL.length >> 1;
  const around = LINES >> 1;
  const edges: { slope: number; blur: number }[] = [];
  const everywhere: number[] = [];
  const sharp = new Float32Array(length);
  const soft = new Float32Array(length);
  const slope = (of: Float32Array, i: number) => Math.abs((of[i + 1] ?? 0) - (of[i - 1] ?? 0));
  for (let row = around; row < count - around; row += around + 1) {
    for (let i = 0; i < length; i++) {
      let sum = 0;
      for (let k = -around; k <= around; k++) sum += grey[(row + k) * line + i * next] ?? 0;
      sharp[i] = sum / LINES;
    }
    for (let i = r; i < length - r; i++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += (sharp[i + k] ?? 0) * (KERNEL[k + r] ?? 0);
      soft[i] = sum;
    }
    for (let i = r + 1; i < length - r - 1; i++) {
      const here = slope(sharp, i);
      if (i % 5 === 0) everywhere.push(here);
      if (here < 0.01 || here < slope(sharp, i - 1) || here <= slope(sharp, i + 1)) continue;
      // An edge that loses nothing is wider than the test can see, such as one smeared by a moving hand.
      const ratio = Math.max(1.0001, here / Math.max(1e-6, slope(soft, i)));
      edges.push({
        slope: here,
        blur: Math.min(MAX_BLUR, TEST_BLUR / Math.sqrt(ratio * ratio - 1)),
      });
    }
  }
  // Most of a label is plain paper, where the slopes are noise. In a bell curve 30% lie within 0.385 sigma.
  const noise = share(everywhere, 0.3) / 0.385;
  // Not the very steepest: one speck of dust or the rim of a reflection must not outweigh the print.
  const least = Math.max(
    5 * noise,
    0.35 *
      share(
        edges.map((e) => e.slope),
        0.95,
      ),
  );
  const strong = edges.filter((e) => e.slope > least).map((e) => e.blur);
  // Lines of small print seem sharper than they are, so the softer edges are nearer to the truth.
  return strong.length < MIN_EDGES ? undefined : share(strong, 0.8);
}

/** The value that this share of all values lies below. */
function share(values: readonly number[], part: number): number {
  return Float64Array.from(values).sort()[Math.floor(values.length * part)] ?? 0;
}

export interface Glare {
  /** Share of the label and of the rest of the slab's inside that is burnt out to plain white. */
  label: number;
  card: number;
}
/** Where the card can be, for every grader: inside the plastic frame and below the label. */
const CARD = [0.12, 0.23, 0.88, 0.92] as const;
const BLOCK = 10;

/**
 * Counts blocks of 10 x 10 pixels (0.7 mm) that hold nothing but white. A single white pixel is print; a whole block is
 * a reflection or a photo that is too bright. Weaker glare, which only makes the card paler, looks like a pale card and
 * is not found, even where it hides light print on a dark label: only reading the label shows that.
 */
export function measureGlare(slab: Raster): Glare {
  return { label: burntOut(slab, LABEL), card: burntOut(slab, CARD) };
}

function burntOut(
  { data, width, height, channels }: Raster,
  area: readonly [number, number, number, number],
): number {
  const [left, top, right, bottom] = area.map((share, i) =>
    Math.round(share * (i % 2 ? height : width)),
  ) as [number, number, number, number];
  let burnt = 0,
    all = 0;
  for (let y = top; y + BLOCK <= bottom; y += BLOCK)
    for (let x = left; x + BLOCK <= right; x += BLOCK) {
      let white = 0;
      for (let j = 0; j < BLOCK; j++)
        for (let i = 0; i < BLOCK; i++) {
          const at = ((y + j) * width + x + i) * channels;
          const [r = 0, g = 0, b = 0] = [data[at], data[at + 1], data[at + 2]];
          const least = Math.min(r, g, b);
          // The reflection of a warm or cool lamp fills only two of the three channels.
          if (least >= 200 && r + g + b - least - Math.max(r, g, b) >= 250) white++;
        }
      if (white >= BLOCK * BLOCK * 0.95) burnt++;
      all++;
    }
  return burnt / all;
}

/**
 * When we ask for a better photo. These were measured on generated photos only, so nothing is refused.
 * Look at them again with real slabs.
 */
const WARN = { width: 900, blur: 2.2, labelGlare: 0.03, cardGlare: 0.04 };

export interface Measured {
  /** Of the slab in the photo, in pixels. */
  width: number;
  /** null = no printed label can be seen. */
  blur: number | null;
  labelGlare: number;
  cardGlare: number;
}

export function measure(plate: Raster, corners: Corners): Measured {
  const glare = measureGlare(plate);
  return {
    width: Math.round(slabWidth(corners)),
    blur: measureBlur(plate) ?? null,
    labelGlare: glare.label,
    cardGlare: glare.card,
  };
}

export function warningsFor({ width, blur, labelGlare, cardGlare }: Measured): PhotoWarning[] {
  const warnings: PhotoWarning[] = [];
  if (width < WARN.width) warnings.push('too_small');
  if (blur === null) warnings.push('no_label');
  else if (blur > WARN.blur) warnings.push('blurred');
  if (labelGlare > WARN.labelGlare || cardGlare > WARN.cardGlare) warnings.push('glare');
  return warnings;
}
