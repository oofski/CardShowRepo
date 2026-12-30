/* oxlint-disable typescript/no-non-null-assertion -- loops over pixels, whose bounds are checked once */
import { bent, type Edge, type Logs, type Path } from './find-edge.ts';

// Measures how much light a shadow has taken, how soft its edge is and where it goes: the shade that makes the picture
// across the edge as calm as it can be. And it says whether that worked.

/** What a shadow has done to the light, all along its edge. */
export interface Shade extends Path {
  /** How far the edge is from the path, at places along it that are `knot` cells apart. The middle one is in the middle. */
  bends: Float32Array;
  knot: number;
  /** How wide the soft edge is. */
  soft: number;
  /** The light that is missing in the shadow, as a logarithm: of all light, and of red, green and blue. */
  less: readonly [number, number, number, number];
  /**
   * How much of it is missing at each distance from the edge, 0 to 1, from REACH cells in the shadow to REACH in the light.
   * Of all light, and of red, green and blue, because near its edge a shadow has the colour of the other lamp.
   */
  shapes: readonly Float32Array[];
}
const REACH = 70;
const KNOTS = 13;
/** Between two of them. Together they are as long as the picture. */
const KNOT = 46;
/** Half of the width of the strip along the edge that is looked at, and the distance over which a change is measured. */
const STRIP = 72;
const LAG = 2;

/** From 0 in the light to 1 in the shadow, with a soft start and end. */
function depthOf(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return u * u * u * (u * (6 * u - 15) + 10);
}
/** The light that is left at this distance from the edge, as a logarithm. */
const leftAt = (away: number, soft: number, less: number): number =>
  Math.log(1 - (1 - Math.exp(-less)) * depthOf(0.5 - away / soft));

export function bendAt({ bends, knot }: Pick<Shade, 'bends' | 'knot'>, along: number): number {
  const count = bends.length;
  const at = Math.max(0, Math.min(count - 1.001, along / knot + (count - 1) / 2));
  const k = Math.floor(at);
  const t = at - k;
  return bends[k]! * (1 - t) + bends[k + 1]! * t;
}
export function shapeAt(shape: Float32Array, away: number): number {
  const at = Math.max(0, Math.min(2 * REACH - 0.001, away + REACH));
  const k = Math.floor(at);
  const t = at - k;
  return shape[k]! * (1 - t) + shape[k + 1]! * t;
}

/** How the picture changes across the edge: in rows along it, every LAG cells. */
interface Strip {
  /** Where each row is. */
  along: Float32Array;
  /** How much each row counts: the card more than what is next to it. */
  weight: Float32Array;
  /** The change over LAG cells of all light, red, green and blue. NaN: at a rim, or not on the photo. */
  change: readonly Float32Array[];
  /** So many rows are looked at together: 6 mm of the edge. */
  part: number;
}
const PLACES = (2 * STRIP) / LAG;
const SOME_COLOUR = Math.log(0.03);

function stripOf(logs: Logs, path: Path, first = -Infinity, last = Infinity, apart = 3): Strip {
  const { columns, rows, values, zone } = logs;
  const long = Math.ceil(Math.hypot(columns, rows) / 2);
  const [nx, ny] = [Math.cos(path.turn), Math.sin(path.turn)];
  const along: number[] = [];
  const weight: number[] = [];
  const changes = values.map(() => [] as number[]);
  for (let at = -long; at <= long; at += apart) {
    if (at < first || at > last) continue;
    const away = bent(path, at);
    let [seen, onCard] = [0, 0];
    const cells: number[] = [];
    for (let k = 0; k <= PLACES; k += 1) {
      const off = away + k * LAG - STRIP;
      const x = Math.floor(columns / 2 + off * nx - at * ny);
      const y = Math.floor(rows / 2 + off * ny + at * nx);
      const isOn = x >= 0 && y >= 0 && x < columns && y < rows;
      const cell = isOn && zone[y * columns + x] !== 0 ? y * columns + x : -1;
      cells.push(cell);
      if (cell < 0 || Math.abs(k * LAG - STRIP) > 12) continue;
      seen += 1;
      if (zone[cell] === 1) onCard += 1;
    }
    if (seen < 6) continue;
    along.push(at);
    weight.push(onCard > 5 ? 1 : 0.35);
    for (const [index, change] of changes.entries()) {
      for (let k = 0; k < PLACES; k += 1) {
        const [first, second] = [cells[k]!, cells[k + 1]!];
        const isOne =
          first >= 0 &&
          second >= 0 &&
          zone[first] === zone[second] &&
          // A colour that there is hardly any of says nothing about its share.
          (index === 0 || Math.min(values[index]![first]!, values[index]![second]!) > SOME_COLOUR);
        change.push(isOne ? values[index]![second]! - values[index]![first]! : NaN);
      }
    }
  }
  return {
    along: Float32Array.from(along),
    weight: Float32Array.from(weight),
    change: changes.map((change) => Float32Array.from(change)),
    part: 24 / apart,
  };
}

/** The change over LAG cells that a shade alone makes, for each half cell of distance from its edge. */
function changesOf(left: (away: number) => number, reach: number): Float32Array {
  const own = new Float32Array(4 * reach + 2);
  for (let k = 0; k < own.length; k += 1) {
    const away = k / 2 - reach;
    own[k] = left(away + LAG) - left(away);
  }
  return own;
}
const softChanges = (soft: number, less: number) =>
  changesOf((away) => leftAt(away, soft, less), Math.ceil(soft / 2) + LAG + 1);

/** How much changes across the edge when a shade with these changes is taken back. The right one leaves only the print. */
function unrest(
  { along, weight, change }: Strip,
  edge: Pick<Shade, 'bends' | 'knot'>,
  own: Float32Array,
  colour = 0,
  first = 0,
  end = along.length,
): number {
  const reach = (own.length - 2) / 4;
  const all = change[colour]!;
  let sum = 0;
  for (let row = first; row < end; row += 1) {
    const middle = bendAt(edge, along[row]!) + STRIP;
    let here = 0;
    for (let k = 0; k < PLACES; k += 1) {
      const value = all[row * PLACES + k]!;
      if (Number.isNaN(value)) continue;
      const at = Math.round((k * LAG - middle + reach) * 2);
      here += Math.abs(at < 0 || at >= own.length ? value : value - own[at]!);
    }
    sum += here * weight[row]!;
  }
  return sum;
}

/** So far next to the card the edge has to be seen. */
const BESIDE = 40;

/**
 * Finds the shade that makes the picture across the edge as calm as it can be. isPart: only for the part of the edge
 * where it is seen.
 */
export function fitShade(logs: Logs, edge: Edge, isPart = false): { shade: Shade; strip: Strip } {
  // The light is on the side where the distance is above 0.
  const path: Path =
    edge.share > 0
      ? { turn: edge.turn, off: edge.off, bow: edge.bow }
      : { turn: edge.turn + Math.PI, off: -edge.off, bow: -edge.bow };
  // Turned around, the places along it are, too.
  const way = edge.share > 0 ? 1 : -1;
  const ends = [way * (edge.from - Math.sign(edge.to - edge.from) * BESIDE), way * edge.to];
  const [first, last] = isPart ? [Math.min(...ends), Math.max(...ends)] : [-Infinity, Infinity];
  const strip = stripOf(logs, path, first, last, 6);
  let less = Math.max(0.3, Math.abs(edge.share));
  let soft = [6, 12, 24, 48][edge.step]!;
  const bends = new Float32Array(KNOTS);
  // A bend costs a little, so that print alone does not make one.
  const stiff = 0.0006 * strip.along.length;
  const bending = () => {
    let sum = 0;
    for (let k = 1; k < KNOTS - 1; k += 1) {
      sum += Math.abs(bends[k - 1]! - 2 * bends[k]! + bends[k + 1]!);
    }
    return stiff * sum;
  };
  const cost = () => unrest(strip, { bends, knot: KNOT }, softChanges(soft, less)) + bending();
  let now = cost();
  const attempt = (change: () => void, back: () => void): boolean => {
    change();
    const next = cost();
    if (next < now - 1e-6) {
      now = next;
      return true;
    }
    back();
    return false;
  };
  const move = (by: number, from = 0, to = KNOTS) => {
    for (let k = from; k < to; k += 1) bends[k]! += by;
  };
  for (const size of [8, 4, 2, 1, 0.5]) {
    for (let turn = 0, isBetter = true; isBetter && turn < 6; turn += 1) {
      isBetter = false;
      for (const sign of [1, -1]) {
        const by = sign * size;
        isBetter =
          attempt(
            () => move(by),
            () => move(-by),
          ) || isBetter;
        const factor = 1 + 0.045 * by;
        isBetter =
          attempt(
            () => {
              soft *= factor;
            },
            () => {
              soft /= factor;
            },
          ) || isBetter;
        const more = 0.03 * by;
        isBetter =
          attempt(
            () => {
              less += more;
            },
            () => {
              less -= more;
            },
          ) || isBetter;
        for (let k = 0; k < KNOTS; k += 1) {
          isBetter =
            attempt(
              () => move(by, k, k + 1),
              () => move(-by, k, k + 1),
            ) || isBetter;
        }
        // Turned a little.
        const lean = (way: number) => {
          for (let k = 0; k < KNOTS; k += 1) bends[k]! += (way * by * (k - 6)) / 6;
        };
        isBetter =
          attempt(
            () => lean(1),
            () => lean(-1),
          ) || isBetter;
      }
      if (soft < 2.5 || soft > 110 || less < 0.1 || less > 2.6) break;
    }
  }
  const lessOf = (colour: number) => {
    const seen = strip.change[colour]!.filter((value) => !Number.isNaN(value)).length;
    if (seen < 0.3 * strip.change[0]!.length) return less * (1 + edge.lean[colour - 1]!);
    // The light of another lamp is known from the first look.
    const start = less * (1 + edge.lean[colour - 1]!);
    let best = { less: start, cost: Infinity };
    for (let by = -0.12; by <= 0.121; by += 0.03) {
      const here = Math.max(0.05, start + by);
      const cost = unrest(strip, { bends, knot: KNOT }, softChanges(soft, here), colour);
      if (cost < best.cost) best = { less: here, cost };
    }
    return best.less;
  };
  const shape = Float32Array.from(
    { length: 2 * REACH + 1 },
    (_, at) => -leftAt(at - REACH, soft, less) / less,
  );
  const all = [less, lessOf(1), lessOf(2), lessOf(3)] as const;
  const shapes = [shape, shape, shape, shape];
  const shade = { ...path, bends, knot: KNOT, soft, shapes, less: all };
  return { shade, strip };
}
/** How each part of the edge likes the shade that was found for all of it. */
function partsOf(strip: Strip, shade: Shade): Part[] {
  const { soft } = shade;
  const less = shade.less[0];
  const parts: Part[] = [];
  const { weight, part } = strip;
  for (let first = 0; first < weight.length;) {
    let end = first + 1;
    while (end < weight.length && weight[end] === weight[first] && end < first + part) end += 1;
    if (end >= first + part / 2) {
      const cost = (share: number) =>
        unrest(strip, shade, softChanges(soft, less * share), 0, first, end) / weight[first]!;
      const now = cost(1);
      let best = { share: 1, cost: now };
      for (const share of [0.4, 0.55, 0.7, 0.85, 1.15, 1.3, 1.5]) {
        const here = cost(share);
        if (here < best.cost) best = { share, cost: here };
      }
      const calmer = (cost(0) - now) / (less * (end - first));
      parts.push({ calmer, wants: best.share, isOnCard: weight[first] === 1 });
    }
    first = end;
  }
  return parts;
}
interface Part {
  /** 1: all that the shade itself makes is gone, below 0: there was no shade. */
  calmer: number;
  /** How much of the light it would like to have back. 1: just as much as the others. */
  wants: number;
  isOnCard: boolean;
}

/** Whether it is a shadow: what is next to the card and what is on it become calmer by the same light. */
export function isShadow(logs: Logs, edge: Edge, least: number): boolean {
  const { shade, strip } = fitShade(logs, edge, true);
  const parts = partsOf(strip, shade);
  const onCard = parts.filter(({ isOnCard }) => isOnCard);
  const calm = onCard.reduce((sum, { calmer }) => sum + calmer, 0) / Math.max(1, onCard.length);
  if (shade.less[0] < 1.1 * least || onCard.length < (calm > 0.7 ? 2 : 3)) return false;
  const share = (isGood: (part: Part) => boolean) => onCard.filter(isGood).length / onCard.length;
  // How much of it fits everywhere.
  const fits = share(({ calmer, wants }) => calmer > 0.2 && wants >= 0.7 && wants <= 1.3);
  // Busy print hides a part of a long edge, and can seem to want more light than it has lost. It never wants less.
  const most = share(({ calmer, wants }) => calmer > 0.15 && wants >= 0.7);
  if (fits < 0.7 && (onCard.length < 4 || calm < 0.25 || most < 0.65)) return false;
  return goesOn(logs, shade, true) || goesOn(logs, shade, false);
}

/** Whether an edge is there next to the card, too. It can turn off, and the table can lose more of the lamp than the card. */
function goesOn(logs: Logs, shade: Shade, isFirst: boolean): boolean {
  const { along, weight } = stripOf(logs, shade, -Infinity, Infinity, 6);
  const rows = Array.from(along).filter((_, row) => weight[row] === 1);
  if (rows.length === 0) return false;
  const [way, rim] = isFirst ? [-1, rows[0]!] : [1, rows.at(-1)!];
  // The last 12 mm on the card, and what comes after them.
  const [first, last] = [rim - way * 48, rim + way * BESIDE];
  const strip = stripOf(logs, shade, Math.min(first, last), Math.max(first, last), 6);
  const { bends, knot } = finer(shade);
  return TURNS_OFF.some(([by, slope]) => {
    const other = bends.map((bend, k) => {
      const away = way * ((k - (bends.length - 1) / 2) * knot - rim);
      return away <= 0 ? bend : bend + by * Math.min(1, away / 10) + slope * away;
    });
    const parts = partsOf(strip, { ...shade, bends: other, knot });
    const least = 0.25 + 0.1 * Math.abs(slope);
    const isGood = ({ calmer, wants }: Part) => calmer > least && wants >= 0.7;
    const beside = parts.filter(({ isOnCard }) => !isOnCard);
    const onRim = parts.filter(({ isOnCard }) => isOnCard);
    return (
      beside.length > 0 && beside.filter(isGood).length >= 0.5 * beside.length && onRim.some(isGood)
    );
  });
}
/** How an edge can go on next to the card: moved by so many cells, and turned. */
const TURNS_OFF = [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2].flatMap((slope) =>
  [0, 8, -8].map((by) => [by, slope] as const),
);

/**
 * Whether taking this shade back works: every part of the edge on the card becomes calmer by it, and nearly all of them
 * would like to have just as much light. Print, a finger and a second shadow fail here.
 */
export function works(strip: Strip, shade: Shade): boolean {
  const parts = partsOf(strip, shade).filter(({ isOnCard }) => isOnCard);
  const calm = parts.map(({ calmer }) => calmer);
  const odd = parts.filter(({ wants }) => wants <= 0.7 || wants >= 1.3).length;
  // Busy print can hide one part of the edge.
  const hidden = calm.filter((value) => value < 0.12).length;
  return (
    parts.length > 3 &&
    shade.soft > 3 &&
    shade.less[0] < MOST_LESS &&
    Math.max(...shade.less) - Math.min(...shade.less) < 0.75 * shade.less[0] &&
    hidden <= 1 &&
    Math.min(...calm) > -0.25 &&
    calm.reduce((sum, value) => sum + value, 0) / calm.length > 0.36 &&
    odd <= 0.25 * parts.length
  );
}
/** The places of a finer edge are so many cells apart: 4 mm. */
const FINE = 15;

/** The same bends, at places that are closer together. */
function finer(shade: Shade): Pick<Shade, 'bends' | 'knot'> {
  const count = 2 * Math.ceil((KNOTS * KNOT) / 2 / FINE) + 1;
  const bends = Float32Array.from({ length: count }, (_, k) =>
    bendAt(shade, (k - (count - 1) / 2) * FINE),
  );
  return { bends, knot: FINE };
}

/** Follows the edge more closely, and takes the form of its soft side from the photo itself. */
export function refineShade(logs: Logs, shade: Shade): { shade: Shade; strip: Strip } {
  const strip = stripOf(logs, shade);
  const { along, weight } = strip;
  const { bends } = finer(shade);
  const count = bends.length;
  const shapes = shade.shapes.map((shape) => Float32Array.from(shape));
  const edge = { bends, knot: FINE };
  const ownOf = (colour: number) =>
    changesOf((away) => -shade.less[colour]! * shapeAt(shapes[colour]!, away), REACH - LAG);
  swingEnds(strip, edge, ownOf(0));
  for (const sizes of [
    [6, 3, 1],
    [1, 0.5],
    [0.5, 0.25],
  ]) {
    const own = ownOf(0);
    for (const size of sizes) {
      for (let turn = 0, isBetter = true; isBetter && turn < 8; turn += 1) {
        isBetter = false;
        for (let k = 1; k < count - 1; k += 1) {
          const place = (k - (count - 1) / 2) * FINE;
          let first = 0;
          while (first < along.length && along[first]! < place - FINE) first += 1;
          let end = first;
          while (end < along.length && along[end]! < place + FINE) end += 1;
          if (end - first < 4) continue;
          const cost = () => {
            let bending = 0;
            for (let i = Math.max(1, k - 1); i <= Math.min(count - 2, k + 1); i += 1) {
              bending += Math.abs(bends[i - 1]! - 2 * bends[i]! + bends[i + 1]!);
            }
            return unrest(strip, edge, own, 0, first, end) + 0.12 * bending;
          };
          const middle = bends[k]!;
          let best = { bend: middle, cost: cost() };
          for (const by of [-size, size]) {
            bends[k] = middle + by;
            const here = cost();
            if (here < best.cost - 1e-6) best = { bend: middle + by, cost: here };
          }
          bends[k] = best.bend;
          isBetter ||= best.bend !== middle;
        }
      }
    }
    // What still changes at the same distance everywhere along the edge belongs to the shade, and not to the print.
    const near = nearOf(shade);
    for (const [colour, shape] of shapes.entries()) {
      const rest = restOf(strip, edge, ownOf(colour), (row) => weight[row] === 1, colour);
      const more = new Float32Array(2 * near + 1);
      for (let at = 2 * near - 1; at >= 0; at -= 1) {
        // Each value is a change over LAG cells.
        more[at] = more[at + 1]! + rest[at + REACH - near]! / LAG / shade.less[colour]!;
      }
      // Only its form: how much light is missing far from the edge is known better from all of the picture.
      for (let at = 0; at <= 2 * near; at += 1) {
        const place = at + REACH - near;
        const next = shape[place]! + more[at]! - more[0]! * (1 - at / (2 * near));
        // The colours lose their light nearly together, whatever the print has of each.
        const [low, high] =
          colour === 0 ? [-0.1, 1.1] : [shapes[0]![place]! - 0.1, shapes[0]![place]! + 0.1];
        shape[place] = Math.max(low, Math.min(high, next));
      }
    }
  }
  return { shade: { ...shade, bends, knot: FINE, shapes }, strip };
}

/** The path bends only one way, and an edge can turn off near the rim of the card. Turns each end around each place. */
function swingEnds(strip: Strip, edge: Pick<Shade, 'bends' | 'knot'>, own: Float32Array): void {
  const { along } = strip;
  const { bends } = edge;
  const count = bends.length;
  for (const size of [6, 3, 1]) {
    for (let k = 2; k < count - 2; k += 1) {
      const place = (k - (count - 1) / 2) * FINE;
      const split = along.findIndex((at) => at >= place);
      for (const way of [-1, 1]) {
        const [first, end] = way < 0 ? [0, split] : [split, along.length];
        if (split < 0 || end - first < 4) continue;
        const swing = (by: number) => {
          for (let j = k + way; j >= 0 && j < count; j += way) bends[j]! += by * Math.abs(j - k);
        };
        const cost = () => unrest(strip, edge, own, 0, first, end);
        let now = cost();
        for (const by of [size, -size]) {
          swing(by);
          // It has to be worth the bend.
          const next = cost() + 0.12 * size;
          if (next < now) now = next;
          else swing(-by);
        }
      }
    }
  }
}

/** So far from its middle the soft edge can still be seen. */
const nearOf = ({ soft }: Shade) => Math.round(Math.min(REACH - 6, Math.max(8, 0.75 * soft + 6)));

/** The change that is left at each distance from the edge: what is usual in the rows, without the print that some of them have. */
function restOf(
  { along, change }: Strip,
  edge: Pick<Shade, 'bends' | 'knot'>,
  own: Float32Array,
  isWanted: (row: number) => boolean,
  colour = 0,
): Float32Array {
  const reach = (own.length - 2) / 4;
  const found = Array.from({ length: 2 * REACH + 1 }, () => [] as number[]);
  const all = change[colour]!;
  for (let row = 0; row < along.length; row += 1) {
    if (!isWanted(row)) continue;
    const middle = bendAt(edge, along[row]!) + STRIP;
    for (let k = 0; k < PLACES; k += 1) {
      const value = all[row * PLACES + k]!;
      const away = k * LAG - middle;
      const place = Math.round(away) + REACH;
      if (Number.isNaN(value) || place < 0 || place >= found.length) continue;
      const at = Math.round((away + reach) * 2);
      found[place]!.push(at < 0 || at >= own.length ? value : value - own[at]!);
    }
  }
  const middles = found.map((values) => {
    if (values.length < 3) return 0;
    values.sort((a, b) => a - b);
    return values[values.length >> 1]!;
  });
  return Float32Array.from(middles, (_, at) => {
    const near = middles.slice(Math.max(0, at - 2), at + 3);
    return near.reduce((sum, value) => sum + value, 0) / near.length;
  });
}

/**
 * Whether the edge is still to be seen along 2 cm of it: how far the light goes up and down again across it. A line in
 * the print is only in some of the rows. Where there is much print beside the edge, it says nothing.
 */
export function hasSeam(strip: Strip, shade: Shade): boolean {
  const { weight, part } = strip;
  const less = shade.less[0];
  const own = changesOf((away) => -less * shapeAt(shade.shapes[0]!, away), REACH - LAG);
  const near = nearOf(shade);
  for (let first = 0; first < weight.length; first += part) {
    if (weight[first] !== 1) continue;
    const rest = restOf(
      strip,
      shade,
      own,
      (row) => row >= first && row < first + 3 * part && weight[row] === 1,
    );
    /** How far it goes to both sides of the straight way from one end to the other one. */
    const range = (from: number, to: number) => {
      const way = [0];
      for (let at = Math.round(from) + REACH; at < Math.round(to) + REACH; at += 1) {
        way.push(way.at(-1)! + (rest[at] ?? 0) / LAG);
      }
      const all = way.at(-1)!;
      const off = way.map((value, index) => value - (all * index) / (way.length - 1));
      return Math.max(...off) - Math.min(...off);
    };
    const beside = Math.max(
      range(Math.max(-REACH, -3 * near), -near),
      range(near, Math.min(REACH, 3 * near)),
    );
    if (beside < CALM && range(-near, near) > SEAM) return true;
  }
  return false;
}
const SEAM = 0.12;
const CALM = 0.12;

/** With 83% less light only the grain is left. */
const MOST_LESS = 1.77;

/** A line as thin as a crease is no wider than so many cells, 0.8 mm. */
const THIN = 3;
/** How much lighter or darker it is than what lies on both sides of it: along all of the edge, and along 1.5 cm of it. */
const LINE = 0.014;
const COLOURED_LINE = 0.021;
const SHORT_LINE = 0.03;
/** How much the same print may differ in one colour on the two sides of the edge. */
const OTHER_COLOUR = 0.06;

/**
 * Whether the finished picture shows where the edge was: a thin line, or another colour on one side of it. A buyer would
 * take that for a crease or a stain. Print has lines, too, but none along the edge of a shadow, so it is gone in the middle
 * of all places along it. logs: of the photo with its light back.
 */
export function leavesTrace(logs: Logs, shade: Shade): boolean {
  const { columns, rows, values, zone } = logs;
  const [nx, ny] = [Math.cos(shade.turn), Math.sin(shade.turn)];
  const far = REACH - THIN - 6;
  const wide = far + THIN;
  /** The cells of the card straight across the edge, for each place along it. -1: there is none. */
  const across: Int32Array[] = [];
  const long = Math.ceil(Math.hypot(columns, rows) / 2);
  for (let at = -long; at <= long; at += 2) {
    const away = bent(shade, at) + bendAt(shade, at);
    const cells = new Int32Array(2 * wide + 1).fill(-1);
    let onCard = 0;
    for (let k = -wide; k <= wide; k += 1) {
      const x = Math.floor(columns / 2 + (away + k) * nx - at * ny);
      const y = Math.floor(rows / 2 + (away + k) * ny + at * nx);
      if (x < 0 || y < 0 || x >= columns || y >= rows || zone[y * columns + x] !== 1) continue;
      cells[k + wide] = y * columns + x;
      if (Math.abs(k) < 12) onCard += 1;
    }
    if (onCard > 12) across.push(cells);
  }
  const near = Math.round(Math.min(40, 0.5 * shade.soft + 4)) + THIN;
  /** How much a line stands out at the edge, and further away, where only print can make one. */
  const linesIn = (value: Float32Array, from = 0, to = across.length) => {
    const all: number[] = [];
    for (let k = THIN; k <= 2 * far + THIN; k += 1) {
      const here: number[] = [];
      for (const cells of across.slice(from, to)) {
        const [a, b, c] = [cells[k - THIN]!, cells[k]!, cells[k + THIN]!];
        if (a >= 0 && b >= 0 && c >= 0) here.push(value[b]! - (value[a]! + value[c]!) / 2);
      }
      all.push(here.length < 12 ? 0 : middleOf(here));
    }
    let [atEdge, beside] = [0, 0];
    for (let k = 1; k < all.length - 1; k += 1) {
      const line = Math.abs(all[k - 1]! + all[k]! + all[k + 1]!) / 3;
      if (Math.abs(k - far) <= near) atEdge = Math.max(atEdge, line);
      else beside = Math.max(beside, line);
    }
    return { atEdge, beside };
  };
  const hasLine = values.some(
    (value, colour) => linesIn(value).atEdge > (colour === 0 ? LINE : COLOURED_LINE),
  );
  if (hasLine) return true;
  for (let from = 0; from + 30 <= across.length; from += 10) {
    const { atEdge, beside } = linesIn(values[0], from, from + 30);
    if (atEdge > SHORT_LINE && atEdge > 2 * beside) return true;
  }
  // Two places that are as light, one on each side, are nearly always the same print.
  const others: [number[], number[], number[]] = [[], [], []];
  const [all, ...colours] = values;
  const beyond = Math.round(0.6 * shade.soft + 4);
  for (const cells of across) {
    for (const more of [0, 4, 8, 14]) {
      const [a, b] = [cells[wide - beyond - more] ?? -1, cells[wide + beyond + more] ?? -1];
      if (a < 0 || b < 0) continue;
      const light = all[a]! - all[b]!;
      if (Math.abs(light) > 0.15) continue;
      for (const [c, colour] of colours.entries()) {
        others[c]!.push(colour[a]! - colour[b]! - light);
      }
    }
  }
  if (others[0].length > 30 && others.some((other) => Math.abs(middleOf(other)) > OTHER_COLOUR)) {
    return true;
  }
  return hasTwoWhites(logs, shade, beyond);
}

/** So far beyond the soft edge white is looked for on both sides. */
const BESIDE_EDGE = 60;
/** With so many cells white is seen: 3 mm wide and high. */
const SOME_WHITE = 120;
/** How much warmer or colder it may be on one of them: 5%. More can be seen next to each other. */
const OTHER_WHITE = 0.05;

/**
 * Whether the white of the card has another colour on the two sides of the edge. Everybody sees that on a white border,
 * and a large field of a colour next to it hides it from the look along the whole edge.
 */
function hasTwoWhites(
  { columns, rows, values, zone }: Logs,
  shade: Shade,
  beyond: number,
): boolean {
  const [nx, ny] = [Math.cos(shade.turn), Math.sin(shade.turn)];
  const [all, red, , blue] = values;
  const near: { at: number; isLit: boolean }[] = [];
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const at = y * columns + x;
      // White and light grey, also in the light of a lamp and on old paper.
      if (zone[at] !== 1 || Math.abs(red[at]! - blue[at]!) > 0.6) continue;
      const [u, v] = [x + 0.5 - columns / 2, y + 0.5 - rows / 2];
      const along = v * nx - u * ny;
      const away = u * nx + v * ny - bent(shade, along) - bendAt(shade, along);
      if (Math.abs(away) < beyond || Math.abs(away) > beyond + BESIDE_EDGE) continue;
      near.push({ at, isLit: away > 0 });
    }
  }
  const lightest = near.map(({ at }) => all[at]!).sort((a, b) => a - b)[
    Math.floor(near.length * 0.98)
  ];
  if (lightest === undefined) return false;
  const [lit, dark] = [true, false].map((isLit) =>
    near.filter((one) => one.isLit === isLit && all[one.at]! > lightest - 0.35),
  );
  if (lit!.length < SOME_WHITE || dark!.length < SOME_WHITE) return false;
  const off = (of: (at: number) => number) => {
    const middle = (side: typeof near) => middleOf(side.map(({ at }) => of(at)));
    return Math.abs(middle(lit!) - middle(dark!));
  };
  return (
    off((at) => red[at]! - blue[at]!) > OTHER_WHITE ||
    off((at) => red[at]! - all[at]!) > OTHER_COLOUR ||
    off((at) => blue[at]! - all[at]!) > OTHER_COLOUR
  );
}
function middleOf(values: number[]): number {
  values.sort((a, b) => a - b);
  return values[values.length >> 1]!;
}
