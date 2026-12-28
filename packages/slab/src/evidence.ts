/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Corners } from '@app/domain';
import { project, type Raster, rectangleToCorners } from './geometry.ts';

/** The plate that the measures below are given in: 1200 x 1980, so 1 mm is about 15 units. */
const plate = { width: 1200, height: 1980 };

export interface Evidence {
  /** For each corner, the share of the best common arc on which the photo has an edge. */
  arcs: readonly number[];
  radius: number;
  /** How far the contents (rims, label, card) are out of the middle, in plate units. A case holds them centred. */
  offCentre: number;
  /** How alike the left and the right side are at that place, 0 to 1. */
  alike: number;
}

type Read = (u: number, v: number, out: Float32Array) => void;

function reader({ data, width, height, channels }: Raster, corners: Corners): Read {
  const m = rectangleToCorners(plate.width, plate.height, corners);
  return (u, v, out) => {
    const [px, py] = project(m, u, v);
    const x = Math.max(0, Math.min(width - 1.001, px - 0.5));
    const y = Math.max(0, Math.min(height - 1.001, py - 0.5));
    const [ix, iy] = [Math.floor(x), Math.floor(y)];
    const [fx, fy] = [x - ix, y - iy];
    const i = (iy * width + ix) * channels;
    const j = i + width * channels;
    for (let c = 0; c < 3; c++)
      out[c] =
        (data[i + c]! * (1 - fx) + data[i + channels + c]! * fx) * (1 - fy) +
        (data[j + c]! * (1 - fx) + data[j + channels + c]! * fx) * fy;
  };
}

const ways = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
] as const;
const angles = Array.from({ length: 25 }, (_, i) => ((9 + i * 3) * Math.PI) / 180);

/** Follows rays from the middle of each rounded corner outwards and asks on which common radius all four have an edge. */
function findArcs(read: Read): { arcs: number[]; radius: number } {
  const radii = Array.from({ length: 49 }, (_, i) => 4 + i * 2);
  const near = new Float32Array(3);
  const far = new Float32Array(3);
  let best = { arcs: [0, 0, 0, 0], radius: 0, score: -1 };
  for (const radius of radii) {
    const arcs = ways.map(([sx, sy]) => {
      const cx = sx < 0 ? radius : plate.width - radius;
      const cy = sy < 0 ? radius : plate.height - radius;
      const jump = (angle: number, r: number) => {
        // Three rays next to each other calm the noise.
        let most = 0;
        const sums = [0, 0, 0];
        for (const lean of [-0.03, 0, 0.03]) {
          const dx = sx * Math.cos(angle + lean);
          const dy = sy * Math.sin(angle + lean);
          read(cx + dx * (r - 2.5), cy + dy * (r - 2.5), near);
          read(cx + dx * (r + 2.5), cy + dy * (r + 2.5), far);
          for (let c = 0; c < 3; c++) sums[c]! += (far[c]! - near[c]!) / 3;
        }
        for (const s of sums) most = Math.max(most, Math.abs(s));
        return most;
      };
      let hits = 0;
      for (const angle of angles) {
        const here = Math.max(
          jump(angle, radius - 1),
          jump(angle, radius),
          jump(angle, radius + 1),
        );
        const outside = Math.max(
          jump(angle, radius + 7),
          jump(angle, radius + 11),
          jump(angle, radius + 15),
        );
        if (here > 4 && here > 1.5 * outside) hits++;
      }
      return hits / angles.length;
    });
    const score = Math.min(...arcs) + arcs.reduce((a, b) => a + b) / 4;
    if (score > best.score) best = { arcs, radius, score };
  }
  return best;
}

const depth = 260;
const rows = 90;
/** For each distance from the left or right side: in how many rows of the photo is there an upright edge? */
function edgesInward(read: Read, side: -1 | 1): Float32Array {
  const share = new Float32Array(depth);
  const line = new Float32Array((depth + 8) * 3);
  const colour = new Float32Array(3);
  const strength = new Float32Array(depth + 8);
  for (let r = 0; r < rows; r++) {
    const v = plate.height * (0.06 + (0.88 * r) / (rows - 1));
    line.fill(0);
    for (let t = 0; t < depth + 8; t++)
      for (const dv of [-3, 0, 3]) {
        read(side < 0 ? t - 4 : plate.width - t + 4, v + dv, colour);
        for (let c = 0; c < 3; c++) line[t * 3 + c]! += colour[c]! / 3;
      }
    strength.fill(0);
    for (let t = 2; t < depth + 6; t++)
      for (let c = 0; c < 3; c++)
        strength[t] = Math.max(
          strength[t]!,
          Math.abs(line[(t + 2) * 3 + c]! - line[(t - 2) * 3 + c]!),
        );
    const usual = strength.slice().sort()[strength.length >> 1]!;
    for (let t = 3; t < depth + 5; t++) {
      const s = strength[t]!;
      if (s < Math.max(5, 2 * usual) || s < strength[t - 1]! || s <= strength[t + 1]!) continue;
      for (let q = Math.max(0, t - 6); q <= Math.min(depth - 1, t - 2); q++)
        share[q] = share[q]! + (1 - Math.abs(q - t + 4) / 3) / rows;
    }
  }
  return share;
}

function compareSides(read: Read): { offCentre: number; alike: number } {
  const left = edgesInward(read, -1);
  const right = edgesInward(read, 1);
  // The outer edge itself is at 0 on both sides by construction, so it says nothing.
  const from = 14;
  let best = { offCentre: 0, alike: -1 };
  for (let shift = -90; shift <= 90; shift++) {
    let [ab, aa, bb] = [0, 0, 0];
    for (let t = from; t < depth; t++) {
      const u = t + shift;
      if (u < from || u >= depth) continue;
      const a = left[t]!;
      const b = right[u]!;
      ab += a * b;
      aa += a * a;
      bb += b * b;
    }
    const alike = (ab / Math.sqrt(aa * bb + 1e-9)) * (1 - Math.abs(shift) / 900);
    if (alike > best.alike) best = { offCentre: Math.abs(shift) / 2, alike };
  }
  return best;
}

export function gatherEvidence(photo: Raster, corners: Corners): Evidence {
  const read = reader(photo, corners);
  const { arcs, radius } = findArcs(read);
  return { arcs, radius, ...compareSides(read) };
}
