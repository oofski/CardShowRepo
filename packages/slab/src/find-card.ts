/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import type { Corners, Point } from '@app/domain';
import { findFigures } from './detect.ts';
import type { Raster } from './geometry.ts';
import { meet } from './refine.ts';
import type { FoundSlab } from './find-slab.ts';
import { cardWidth, SMALL_CARD } from './measure.ts';
import { cardShape, farFromCard } from './shape.ts';

// A card can lie in a sleeve, and that in a toploader, and each of them has an outline as straight as its own. This
// finds the outline of the card itself. Plastic is clear, so what lies behind it goes on inside of its outline.

/** So many places along a side are looked at. */
const STATIONS = 64;
/** The part of a side between its corners, which can be round or under a finger. */
const [BEGIN, END] = [0.05, 0.95];
/** How far outside and inside of a first outline the edges are looked for, as a share of the width. */
const [OUTSIDE, INSIDE] = [0.045, 0.14];
/** From where to where the colour next to an edge is taken, as a share of the width. */
const [NEAR, FAR] = [0.008, 0.016];
const MOST_LINES = 9;
/** So many ways to put four of them together are looked at closely. */
const MOST_PICKS = 2_500;

/** A straight edge along one side of the figure. */
interface Edge {
  line: readonly [Point, Point];
  /** The share of the places where it is seen. */
  seen: number;
  /** How far inside of the first outline it lies, in pixels, in its middle. */
  depth: number;
  strength: number;
  /** The share of the places where it has the same on both sides, as clear plastic has. */
  same: number;
  /** Whether these places are so different along the edge that this is no chance. */
  isClear: boolean;
  /** The share where it is only darker on the inner side, as in a shadow. */
  shade: number;
}
/** The colours in a strip along one side. Column 0 is outside. */
interface Strip {
  span: number;
  zero: number;
  colour: Float32Array;
  at: (station: number, column: number) => Point;
}

function readStrip(photo: Raster, from: Point, to: Point, outside: number, inside: number): Strip {
  const { data, width, height } = photo;
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const [ux, uy] = [(to[0] - from[0]) / length, (to[1] - from[1]) / length];
  // For corners in clockwise order (-uy, ux) points into the figure.
  const at = (station: number, column: number): Point => {
    const along = (BEGIN + ((END - BEGIN) * station) / (STATIONS - 1)) * length;
    const deep = column - outside;
    return [from[0] + ux * along - uy * deep, from[1] + uy * along + ux * deep];
  };
  const span = outside + inside + 1;
  const colour = new Float32Array(STATIONS * span * 3);
  for (let station = 0; station < STATIONS; station += 1) {
    for (let column = 0; column < span; column += 1) {
      const [px, py] = at(station, column);
      const out = (station * span + column) * 3;
      for (let along = -4; along <= 4; along += 2) {
        const x = Math.max(0, Math.min(width - 1.001, px + ux * along - 0.5));
        const y = Math.max(0, Math.min(height - 1.001, py + uy * along - 0.5));
        const [ix, iy] = [Math.floor(x), Math.floor(y)];
        const [fx, fy] = [x - ix, y - iy];
        const i = (iy * width + ix) * 3;
        const j = i + width * 3;
        for (let c = 0; c < 3; c += 1) {
          colour[out + c]! +=
            ((data[i + c]! * (1 - fx) + data[i + 3 + c]! * fx) * (1 - fy) +
              (data[j + c]! * (1 - fx) + data[j + 3 + c]! * fx) * fy) /
            5;
        }
      }
    }
  }
  return { span, zero: outside, colour, at };
}

/** How fast the colour changes across the side, at each place of the strip. */
function slopesOf({ span, colour }: Strip): Float32Array {
  const slopes = new Float32Array(STATIONS * span);
  for (let station = 0; station < STATIONS; station += 1) {
    for (let column = 2; column < span - 2; column += 1) {
      const at = (station * span + column) * 3;
      const slope = (c: number) =>
        (2 * colour[at + 6 + c]! +
          colour[at + 3 + c]! -
          colour[at - 3 + c]! -
          2 * colour[at - 6 + c]!) /
        5;
      const [r, g, b] = [slope(0), slope(1), slope(2)];
      const light = 0.299 * r + 0.587 * g + 0.114 * b;
      // JPEG keeps the colours in blocks of 16 pixels, so their edges are less exact than those of the brightness.
      slopes[station * span + column] = Math.max(
        Math.abs(light),
        0.5 * Math.abs(r - light),
        0.5 * Math.abs(b - light),
      );
    }
  }
  return slopes;
}

const middleOf = (values: Float32Array | readonly number[]): number =>
  Float32Array.from(values).sort()[values.length >> 1] ?? 0;

/** The straight edges in a strip, from the outside to the inside. */
function edgesIn(
  strip: Strip,
  slopes: Float32Array,
  length: number,
  close: number,
): Omit<Edge, 'same' | 'isClear' | 'shade'>[] {
  const { span, zero, at } = strip;
  const least = Math.max(1.6, 2.2 * middleOf(slopes));
  /** The exact column of the edge within a pixel of each place, or 0. */
  const ridge = new Float32Array(STATIONS * span);
  const force = new Float32Array(STATIONS * span);
  for (let station = 0; station < STATIONS; station += 1) {
    for (let column = 3; column < span - 3; column += 1) {
      const p = station * span + column;
      const [left, here, right] = [slopes[p - 1]!, slopes[p]!, slopes[p + 1]!];
      if (here < least || here < left || here <= right) continue;
      const exact = column + (left - right) / (2 * (left - 2 * here + right));
      for (let q = p - 1; q <= p + 1; q += 1) {
        if (here > force[q]!) [force[q], ridge[q]] = [here, exact];
      }
    }
  }
  const place = (column: number, lean: number, station: number) =>
    station * span + Math.round(column + lean * (station / (STATIONS - 1) - 0.5));
  const most = Math.round((0.033 * length) / 2) * 2;
  const votes: { column: number; lean: number; score: number }[] = [];
  const rows = new Int32Array(STATIONS);
  const full = 4 * least;
  for (let lean = -most; lean <= most; lean += 2) {
    const room = Math.ceil(Math.abs(lean) / 2) + 2;
    for (let station = 0; station < STATIONS; station += 1) rows[station] = place(0, lean, station);
    for (let column = room; column < span - room; column += 1) {
      let hits = 0;
      let sum = 0;
      for (let station = 0; station < STATIONS; station += 1) {
        const strong = force[rows[station]! + column]!;
        if (strong === 0) continue;
        hits += 1;
        sum += strong < full ? strong / full : 1;
      }
      if (hits >= 0.45 * STATIONS) votes.push({ column, lean, score: hits + 0.5 * sum });
    }
  }
  votes.sort((a, b) => b.score - a.score);
  const edges: Omit<Edge, 'same' | 'isClear' | 'shade'>[] = [];
  for (const vote of votes) {
    if (edges.length === MOST_LINES) break;
    let { column, lean } = vote;
    // A straight line through these places by least squares.
    let [seen, strength] = [0, 0];
    for (let round = 0; round < 2; round += 1) {
      let [n, sx, sy, sxx, sxy, sum] = [0, 0, 0, 0, 0, 0];
      for (let station = 0; station < STATIONS; station += 1) {
        const p = place(column, lean, station);
        const y = ridge[p]!;
        if (y === 0) continue;
        const x = station / (STATIONS - 1) - 0.5;
        n += 1;
        sx += x;
        sy += y;
        sxx += x * x;
        sxy += x * y;
        sum += force[p]!;
      }
      [seen, strength] = [n / STATIONS, sum / Math.max(1, n)];
      if (seen < 0.45) break;
      lean = (n * sxy - sx * sy) / (n * sxx - sx * sx);
      column = (sy - lean * sx) / n;
    }
    if (seen < 0.45) continue;
    // What belongs to this edge is used up, or each edge would come many times.
    for (let station = 0; station < STATIONS; station += 1) {
      const p = place(column, lean, station);
      for (let q = p - 2; q <= p + 2; q += 1) [ridge[q], force[q]] = [0, 0];
    }
    edges.push({
      line: [at(0, column - lean / 2), at(STATIONS - 1, column + lean / 2)],
      seen,
      depth: column - zero,
      strength,
    });
  }
  return edges
    .filter(
      (edge) =>
        // A crease or a second line of the same edge.
        !edges.some(
          (other) =>
            other.seen > 0.8 * edge.seen &&
            Math.abs(other.depth - edge.depth) < close &&
            other.strength > 1.6 * edge.strength,
        ),
    )
    .sort((a, b) => a.depth - b.depth);
}

/** The mean colour between two distances outside of a line, at each station. */
function besides(
  strip: Strip,
  column: number,
  lean: number,
  near: number,
  far: number,
): Float32Array {
  const { span, colour } = strip;
  const out = new Float32Array(STATIONS * 3);
  for (let station = 0; station < STATIONS; station += 1) {
    const middle = column + lean * (station / (STATIONS - 1) - 0.5);
    const [first, last] = [
      Math.max(0, Math.round(middle - far)),
      Math.max(0, Math.round(middle - near)),
    ];
    for (let k = first; k <= last; k += 1) {
      for (let c = 0; c < 3; c += 1) {
        out[station * 3 + c]! +=
          colour[(station * span + Math.min(span - 1, k)) * 3 + c]! / (last - first + 1);
      }
    }
  }
  return out;
}

function readSide(photo: Raster, from: Point, to: Point, width: number): Edge[] {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const strip = readStrip(
    photo,
    from,
    to,
    Math.round(OUTSIDE * width) + 30,
    Math.round(INSIDE * width),
  );
  const found = edgesIn(strip, slopesOf(strip), length, 0.011 * width);
  const columnsOf = ({ line: [a, b] }: Pick<Edge, 'line'>): [number, number] => {
    const [ux, uy] = [(to[0] - from[0]) / length, (to[1] - from[1]) / length];
    const deep = ([x, y]: Point) => (y - from[1]) * ux - (x - from[0]) * uy + strip.zero;
    return [(deep(a) + deep(b)) / 2, deep(b) - deep(a)];
  };
  const edges = found.map((edge) => {
    /** Up to where the colour beside it can be taken, because the next edge can be near. */
    const room = (way: 1 | -1) =>
      Math.min(...found.map(({ depth }) => way * (depth - edge.depth)).filter((gap) => gap > 5));
    return { ...edge, ...compare(strip, ...columnsOf(edge), width, room(-1), room(1)) };
  });
  // The rim of the shadow that the card throws on the table.
  const isShadow = (edge: Edge) =>
    edge.shade > 0.7 &&
    edges.some(({ depth, seen, strength }) => {
      const gap = depth - edge.depth;
      return (
        gap > 0 && gap < 0.018 * width && seen > 0.8 * edge.seen && strength > 1.2 * edge.strength
      );
    });
  return edges.filter((edge) => !isShadow(edge));
}

/** Compares what lies on the two sides of an edge. */
function compare(
  strip: Strip,
  column: number,
  lean: number,
  width: number,
  outside: number,
  inside: number,
): Pick<Edge, 'same' | 'isClear' | 'shade'> {
  const reach = (gap: number): [near: number, far: number] => {
    const far = Math.max(5, Math.min(FAR * width, gap - 5));
    return [Math.max(3, Math.min(NEAR * width, far - 3)), far];
  };
  const [near, far] = reach(outside);
  const [close, deep] = reach(inside);
  const outer = besides(strip, column, lean, near, far);
  const inner = besides(strip, column, lean, -deep, -close);
  let [same, shade] = [0, 0];
  let [sx, sy, sxx, sxy, syy] = [0, 0, 0, 0, 0];
  for (let s = 0; s < STATIONS * 3; s += 3) {
    const [r, g, b] = [
      inner[s]! - outer[s]!,
      inner[s + 1]! - outer[s + 1]!,
      inner[s + 2]! - outer[s + 2]!,
    ];
    const paler = (r + g + b) / 3;
    const tint = Math.max(Math.abs(r - paler), Math.abs(g - paler), Math.abs(b - paler));
    if (paler > -25 && paler < 45 && tint < 12) same += 1 / STATIONS;
    const x = (outer[s]! + outer[s + 1]! + outer[s + 2]!) / 3;
    const y = x + paler;
    const dark = Math.max(0.3, Math.min(1.05, y / Math.max(1, x)));
    const off = [0, 1, 2].map((c) => Math.abs(inner[s + c]! - dark * outer[s + c]!));
    if (Math.max(...off) < 10) shade += 1 / STATIONS;
    sx += x / STATIONS;
    sy += y / STATIONS;
    sxx += (x * x) / STATIONS;
    sxy += (x * y) / STATIONS;
    syy += (y * y) / STATIONS;
  }
  const [vx, vy] = [sxx - sx * sx, syy - sy * sy];
  const alike = (sxy - sx * sy) / Math.sqrt((vx + 1) * (vy + 1));
  // The light of the room changes along a plain table too, but only by a few hundredths.
  const isVaried = Math.sqrt(vx) > Math.max(10, 0.15 * sx);
  return { same, shade, isClear: isVaried && alike > 0.6 && same > 0.75 };
}

/** Four edges that could be those of the card. */
interface Choice {
  corners: Corners;
  edges: readonly Edge[];
  /** Whether other edges lie outside of it, so that these have to be plastic. */
  isInside: boolean;
  /** How well its corners are seen, 0 to 1. */
  corner: number;
  score: number;
}

/** Whether the two edges end where they meet, as those of a real corner do. 0 to 1 for each. */
function closed(photo: Raster, corners: Corners): number {
  const { data, width, height } = photo;
  const light = (x: number, y: number) => {
    const at =
      (Math.max(0, Math.min(height - 1, Math.round(y))) * width +
        Math.max(0, Math.min(width - 1, Math.round(x)))) *
      3;
    return 0.299 * data[at]! + 0.587 * data[at + 1]! + 0.114 * data[at + 2]!;
  };
  let sum = 0;
  for (let i = 0; i < 4; i += 1) {
    const [a, b] = [corners[i]!, corners[(i + 1) % 4]!];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const slope = (along: number) => {
      let most = 0;
      for (let off = -1.5; off <= 1.5; off += 1.5) {
        let step = 0;
        for (let e = -3; e <= 3; e += 1.5) {
          const [x, y] = [a[0] + ux * (along + e) - uy * off, a[1] + uy * (along + e) + ux * off];
          step += (light(x - uy * 2.5, y + ux * 2.5) - light(x + uy * 2.5, y - ux * 2.5)) / 5;
        }
        most = Math.max(most, Math.abs(step));
      }
      return most;
    };
    const usual = middleOf(
      Array.from({ length: 25 }, (_, k) => slope(length * (0.1 + 0.8 * (k / 24)))),
    );
    const share = (from: number, to: number) => {
      let hits = 0;
      for (let k = 0; k < 6; k += 1)
        if (slope(from + ((to - from) * k) / 5) > Math.max(2, 0.4 * usual)) hits += 1;
      return hits / 6;
    };
    const wide = 0.022 * length;
    sum += Math.max(0, share(0.3 * wide, wide) - share(-wide, -0.35 * wide));
    sum += Math.max(
      0,
      share(length - wide, length - 0.3 * wide) - share(length + 0.35 * wide, length + wide),
    );
  }
  return sum / 8;
}

/** Two edges that are so near to each other, as a share of the width, are the same one. */
const SAME = 0.012;

/** Every way to put four of the edges together to a figure that a card can have, the likeliest first. */
function combine(photo: Raster, sides: readonly Edge[][]): Omit<Choice, 'isInside' | 'corner'>[] {
  const strongest = sides.map((edges) => Math.max(...edges.map(({ strength }) => strength)));
  const all: Omit<Choice, 'isInside' | 'corner'>[] = [];
  const [top, right, bottom, left] = sides as [Edge[], Edge[], Edge[], Edge[]];
  for (const a of top)
    for (const b of right)
      for (const c of bottom)
        for (const d of left) {
          const corners: Corners = [
            meet(d.line, a.line),
            meet(a.line, b.line),
            meet(b.line, c.line),
            meet(c.line, d.line),
          ];
          const { aspect, unsure, skew } = cardShape(corners, photo);
          if (skew > 0.05 || aspect < 0.5 || aspect > 2.1) continue;
          // The frame in the print of a card is about 3 hundredths longer than the card, and a sleeve one shorter.
          const shape = 1.5 * Math.exp(-((farFromCard(aspect) / (0.011 + unsure)) ** 2) / 2);
          const edges = [a, b, c, d];
          const seen = edges.reduce(
            (sum, edge, i) =>
              sum + Math.min(0.85, edge.seen) / 0.85 + (0.05 * edge.strength) / strongest[i]!,
            0,
          );
          all.push({ corners, edges, score: seen + shape });
        }
  return all.sort((x, y) => y.score - x.score);
}

/**
 * What speaks for these edges and against the ones outside of them. The border of a card can have the colour of the table,
 * and nobody may cut it away. So the outer edges win unless the ground is seen to go on behind them.
 */
function againstOuter(edges: readonly Edge[], sides: readonly Edge[][], width: number) {
  const outer = sides.map((side, i) =>
    side.filter(({ seen, depth }) => seen >= 0.6 && depth < edges[i]!.depth - SAME * width),
  );
  const isDeep = outer.map((side) => side.length > 0);
  if (!isDeep.includes(true)) return { isInside: false, ground: 0 };
  const sumOf = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
  /** 1: the ground goes on behind the plastic of this side. 0.5: it could, but it is plain there. */
  const clear = outer.map((side) =>
    side.some(({ isClear }) => isClear) ? 1 : side.some(({ same }) => same > 0.85) ? 0.5 : 0,
  );
  const hard = sumOf(outer.map((side) => Math.max(0, ...side.map(({ same }) => 1 - same))));
  if (clear.includes(1) && sumOf(clear) >= 1.5) {
    // And it does not go on behind the card.
    const more = edges.map(({ same }, i) =>
      isDeep[i]! ? Math.max(0, outer[i]![0]!.same - same) : 0,
    );
    return { isInside: true, ground: 0.25 * sumOf(more) - 0.25 * hard };
  }
  const own = sumOf(edges.map(({ same }) => 1 - same));
  // Two clear outlines around it, or none at one side: no border of a card is like that.
  const areTwo = outer.filter((side) => side.length > 1 && side.every(({ same }) => same > 0.7));
  const isOneSided = isDeep.includes(false) && isDeep.filter(Boolean).length > 1;
  const isCase = areTwo.length > 1 || isOneSided;
  return { isInside: true, ground: 0.2 * own - 1.5 - 0.9 * hard + (isCase ? 0.4 : 0) };
}

/** All cards that the edges around a first outline can make, the best ones first. */
function cardsAround(
  photo: Raster,
  first: Corners,
): { choices: Choice[]; sides: readonly Edge[][] } {
  const [a, b, , d] = first;
  const width = Math.min(
    Math.hypot(b[0] - a[0], b[1] - a[1]),
    Math.hypot(d[0] - a[0], d[1] - a[1]),
  );
  const sides = first.map((point, i) => readSide(photo, point, first[(i + 1) % 4]!, width));
  if (sides.some((edges) => edges.length === 0)) return { choices: [], sides };
  const choices = combine(photo, sides)
    .slice(0, MOST_PICKS)
    .map((one) => {
      const { isInside, ground } = againstOuter(one.edges, sides, width);
      return { ...one, isInside, score: one.score + ground };
    })
    .sort((x, y) => y.score - x.score)
    .slice(0, 120)
    .map((one) => {
      const corner = closed(photo, one.corners);
      return { ...one, corner, score: one.score + 2 * corner };
    })
    .sort((x, y) => y.score - x.score);
  return { choices, sides };
}

/**
 * Whether these edges can be those of a sleeve or a toploader. A card whose border has the colour of the table looks the
 * same: only its form is a little longer, and there is no second line close inside of it.
 */
function couldBeCase(
  { edges }: Choice,
  sides: readonly Edge[][],
  { aspect, unsure }: ReturnType<typeof cardShape>,
  wide: number,
): boolean {
  if (edges.some(({ isClear }) => isClear)) return true;
  const alike = edges.filter(({ same }) => same > 0.85).length;
  const isDouble = edges.map(({ depth: own }, i) =>
    sides[i]!.some(
      ({ depth, seen, same }) =>
        depth > own + SAME * wide && depth < own + 0.07 * wide && seen > 0.7 && same > 0.75,
    ),
  );
  if (alike === 4 && isDouble.filter(Boolean).length > 1) return true;
  return alike > 2 && farFromCard(aspect) > 0.004 + unsure;
}

const areaOf = ([a, b, c, d]: Corners): number =>
  Math.abs((a[0] - c[0]) * (b[1] - d[1]) - (b[0] - d[0]) * (a[1] - c[1])) / 2;
/** How far the farthest of the four corners is away from its place in the other figure. */
const apart = (one: Corners, other: Corners): number =>
  Math.max(...one.map(([x, y], i) => Math.hypot(x - other[i]![0], y - other[i]![1])));

/** Where to look: the largest figure that is well seen, the clearest one, and the clearest one of the usual shape. */
function firstOutlines(small: Raster): Corners[] {
  const figures = findFigures(small, 'card').sort((a, b) => b.score - a.score);
  const whole = figures.filter(({ support }) => Math.min(...support) > 0.7);
  const largest = (whole.length > 0 ? whole : figures).toSorted(
    (a, b) => areaOf(b.corners) - areaOf(a.corners),
  )[0];
  const usual = figures.find(({ corners }) => {
    const { aspect } = cardShape(corners, small);
    return farFromCard(aspect) < 0.04;
  });
  const wide = 0.04 * Math.max(small.width, small.height);
  const firsts: Corners[] = [];
  for (const one of [largest, figures[0], usual]) {
    if (one !== undefined && firsts.every((other) => apart(one.corners, other) > wide)) {
      firsts.push(one.corners);
    }
  }
  return firsts.toSorted((a, b) => areaOf(b) - areaOf(a));
}

/** By how much the best outline has to be better than another one. */
const CLEARLY = 0.25;

/**
 * Finds a card without a case, or in a sleeve or a toploader. Undefined: nothing that could be one. small is the same
 * photo with SMALL_SIDE.
 */
export function findCard(photo: Raster, small: Raster): FoundSlab | undefined {
  const [kx, ky] = [photo.width / small.width, photo.height / small.height];
  let best: Choice | undefined;
  let rivals: Choice[] = [];
  let around: readonly Edge[][] = [];
  for (const first of firstOutlines(small)) {
    const large = first.map(([x, y]) => [(x + 0.5) * kx, (y + 0.5) * ky]) as unknown as Corners;
    const { choices, sides } = cardsAround(photo, large);
    const [one] = choices;
    // The print of a card has rectangles, too, so one further inside has to be much better.
    if (one === undefined || (best !== undefined && one.score < best.score + 0.9)) continue;
    [best, rivals, around] = [one, choices, sides];
  }
  if (best === undefined) return undefined;
  const { corners, score } = best;
  const wide = cardWidth(corners);
  const rival = rivals.find((one) => apart(one.corners, corners) > SAME * wide);
  const doubts: string[] = [];
  const say = (isTrue: boolean, doubt: string) => {
    if (isTrue) doubts.push(doubt);
  };
  const shape = cardShape(corners, photo);
  const { aspect, skew, unsure } = shape;
  const rim = 0.004 * Math.max(photo.width, photo.height);
  say(
    corners.some(([x, y]) => x < rim || y < rim || x > photo.width - rim || y > photo.height - rim),
    'cut off by the edge of the photo',
  );
  say(Math.min(...best.edges.map(({ seen }) => seen)) < 0.7, 'a side is not visible');
  // The frame of a border that has the colour of the table is as well seen as a card.
  say(farFromCard(aspect) > (best.isInside ? 0.015 : 0.022) + unsure, 'not the shape of a card');
  say(skew > 0.02, 'not a rectangle');
  say(couldBeCase(best, around, shape, wide), 'it could be a sleeve or a toploader');
  say(best.corner < 0.45, 'the corners are not visible');
  say(rival !== undefined && rival.score > score - CLEARLY, 'two outlines could be the card');
  say(wide < SMALL_CARD, 'too small in the photo');
  return { corners, isSure: doubts.length === 0, doubts };
}
