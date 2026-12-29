import type { Corners } from '@app/domain';
import { fillSpots, findSpots, type Raster, readGrid, straighten } from '@app/slab';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { type Card, cover, type Cover, photographScene, type Scene, shine } from './scenes.ts';

interface Shot {
  photo: Raster;
  corners: Corners;
}
const spotsOn = ({ photo, corners }: Shot) =>
  findSpots(readGrid(straighten(photo, corners, 'card')));
const lit = ({ photo, corners }: Shot, x: number, y: number, size = 70): Shot => ({
  photo: shine(photo, corners, x, y, size),
  corners,
});
/** The same card twice, from a hand that has moved in between. */
async function twice(
  card: Card,
  second: Partial<Scene> = {},
): Promise<{ first: Shot; other: Shot }> {
  const scene: Scene = { ground: 'wood', card, seed: 7, forward: 4, light: 0.85 };
  return {
    first: await photographScene(scene),
    other: await photographScene({ ...scene, turn: 5, side: -5, light: 0.75, grain: 7, ...second }),
  };
}
/** The usual difference between two plates where the light was, and the largest one where it was not. */
function compare(filled: Raster, truth: Shot, covered: Shot) {
  const [is, was, had] = [filled, truth.photo, covered.photo].map(
    (photo) => straighten(photo, truth.corners, 'card').data,
  ) as [Uint8Array, Uint8Array, Uint8Array];
  const off: number[] = [];
  for (const [i, value] of had.entries()) {
    if (Math.abs(value - (was[i] ?? 0)) > 60) off.push(Math.abs((is[i] ?? 0) - (was[i] ?? 0)));
  }
  return off.sort((a, b) => a - b)[Math.floor(off.length * 0.8)] ?? 255;
}

describe('a second photo of the same card', () => {
  const cards: [name: string, card: Card, second?: Partial<Scene>][] = [
    ['of colours', { border: 0xf1f0ea }],
    ['that is dark', { look: 'dark' }],
    ['that is light', { look: 'light', border: 0xf1f0ea }],
  ];
  it.each(cards)('shows what lies under the light: a card %s', async (_name, card) => {
    const { first, other } = await twice(card);
    const covered = lit(first, 0.45, 0.4);
    expect(spotsOn(covered)).toHaveLength(1);
    const filled = fillSpots(covered.photo, covered.corners, ...both(lit(other, 0.7, 0.75)));
    if ('problem' in filled) throw new Error(filled.problem);
    expect(filled.left).toEqual([]);
    expect(spotsOn({ photo: filled.photo, corners: first.corners })).toEqual([]);
    expect(compare(filled.photo, first, covered)).toBeLessThan(26);
  });

  it('changes nothing outside of the covered places', async () => {
    const { first, other } = await twice({});
    const covered = lit(first, 0.3, 0.3, 50);
    const filled = fillSpots(covered.photo, covered.corners, ...both(other));
    if ('problem' in filled) throw new Error(filled.problem);
    const { data, width } = filled.photo;
    let changed = 0;
    let farthest = 0;
    const [a, b, , d] = covered.corners;
    const at = [a[0] + 0.3 * (b[0] - a[0]), a[1] + 0.3 * (d[1] - a[1])] as const;
    for (const [i, value] of data.entries()) {
      if (value === covered.photo.data[i]) continue;
      changed += 1;
      const pixel = Math.floor(i / 3);
      const [x, y] = [pixel % width, Math.floor(pixel / width)];
      farthest = Math.max(farthest, Math.hypot(x - at[0], y - at[1]));
    }
    expect(changed).toBeGreaterThan(20_000);
    expect(farthest).toBeLessThan(260); // the light with its halo, and not the rest of the card
    expect(covered.photo.data).not.toBe(data); // the first one is still there
  });

  it('helps with a foil card, whose rainbow has moved', async () => {
    const { first } = await twice({ look: 'dark', rainbow: 0.1 });
    const { other } = await twice({ look: 'dark', rainbow: 0.45 });
    const covered = lit(first, 0.5, 0.5);
    const filled = fillSpots(covered.photo, covered.corners, ...both(lit(other, 0.2, 0.2)));
    if ('problem' in filled) throw new Error(filled.problem);
    expect(spotsOn({ photo: filled.photo, corners: first.corners })).toEqual([]);
  });

  it('can be upside down', async () => {
    const { first, other } = await twice({ border: 0xf1f0ea });
    const [a, b, c, d] = other.corners;
    const covered = lit(first, 0.5, 0.6);
    const filled = fillSpots(covered.photo, covered.corners, other.photo, [c, d, a, b]);
    if ('problem' in filled) throw new Error(filled.problem);
    expect(compare(filled.photo, first, covered)).toBeLessThan(26);
  });

  it('is refused when it shows another card, and when the light has not moved', async () => {
    const { first, other } = await twice({ border: 0xf1f0ea });
    const covered = lit(first, 0.45, 0.4);
    for (const seed of [8, 9]) {
      const { other: wrong } = await twice({ border: 0xf1f0ea }, { seed });
      expect(fillSpots(covered.photo, covered.corners, ...both(wrong))).toEqual({
        problem: 'other_card',
      });
    }
    expect(fillSpots(covered.photo, covered.corners, ...both(lit(other, 0.47, 0.42)))).toEqual({
      problem: 'same_place',
    });
  });

  it('is refused when only the frame and the name are the same, and the picture is a dark one', async () => {
    const card: Card = { look: 'dark', border: 0xf1f0ea };
    for (const [seed, another] of [
      [9, 8],
      [7, 12],
      [15, 16],
    ] as const) {
      const mine = await photographScene({ ground: 'wood', card, seed, forward: 4, light: 0.85 });
      const { other } = await twice(card, { seed: another });
      const covered = lit(mine, 0.5, 0.35);
      const filled = fillSpots(covered.photo, covered.corners, ...both(other));
      expect('problem' in filled, `${seed} and ${another}`).toBe(true);
    }
  });

  it('is refused when it is another version of the card, whose border has another colour', async () => {
    const { first } = await twice({ border: 0xd6408c });
    // The light is over the border, too, so a piece of another colour would be in it.
    for (const covered of [lit(first, 0.45, 0.4), lit(first, 0.04, 0.5)]) {
      for (const border of [0xd8b03a, 0x2f9a54]) {
        const { other } = await twice({ border });
        const filled = fillSpots(covered.photo, covered.corners, ...both(other));
        expect(filled).toEqual({ problem: 'other_colours' });
      }
    }
  });

  it('can be made under another lamp, much darker, next to a window, or with stronger colours', async () => {
    const { first, other } = await twice({ border: 0xd6408c });
    const covered = lit(first, 0.45, 0.4);
    const changed = (change: (rgb: readonly number[], across: number) => number[]): Shot => {
      const data = new Uint8Array(other.photo.data.length);
      for (let at = 0; at < data.length; at += 3) {
        const across = ((at / 3) % other.photo.width) / other.photo.width;
        const colours = change([...other.photo.data.subarray(at, at + 3)], across);
        data.set(
          colours.map((v) => Math.max(0, Math.min(255, v))),
          at,
        );
      }
      return { photo: { ...other.photo, data }, corners: other.corners };
    };
    const seconds = [
      changed(([r = 0, g = 0, b = 0]) => [r, 0.93 * g, 0.8 * b]),
      changed((colour) => colour.map((v) => 0.55 * v)),
      changed((colour, across) => colour.map((v) => (0.75 + 0.5 * across) * v)),
      changed((colour) => {
        const grey = colour.reduce((sum, v) => sum + v / 3, 0);
        return colour.map((v) => grey + 1.15 * (v - grey));
      }),
    ];
    for (const second of seconds) {
      const filled = fillSpots(covered.photo, covered.corners, ...both(second));
      if ('problem' in filled) throw new Error(filled.problem);
      expect(filled.left).toEqual([]);
      expect(compare(filled.photo, first, covered)).toBeLessThan(30);
    }
  });

  it('is refused when it is blurred, and not for a little softness', async () => {
    const { first, other } = await twice({ border: 0xf1f0ea });
    const covered = lit(first, 0.45, 0.4);
    const { data, ...raw } = other.photo;
    const blurred = async (sigma: number) => {
      const soft = await sharp(data, { raw }).blur(sigma).raw().toBuffer();
      const photo = { ...raw, data: new Uint8Array(soft) };
      return fillSpots(covered.photo, covered.corners, photo, other.corners);
    };
    expect(await blurred(1)).toMatchObject({ left: [] });
    expect(await blurred(3)).toEqual({ problem: 'blurred' });
    expect(await blurred(5)).toEqual({ problem: 'blurred' });
    // A hand that moves blurs one direction only.
    const moved = new Uint8Array(data.length);
    for (let at = 0; at < data.length; at += 1) {
      let sum = 0;
      for (let k = 0; k < 14; k += 1) sum += data[Math.max(at % 3, at - 3 * k)] ?? 0;
      moved[at] = sum / 14;
    }
    expect(
      fillSpots(covered.photo, covered.corners, { ...raw, data: moved }, other.corners),
    ).toEqual({ problem: 'blurred' });
  });

  it('is refused when something else is over the same place: a weaker lamp or a finger', async () => {
    const cards: Card[] = [{ border: 0xf1f0ea }, { look: 'dark' }];
    for (const card of cards) {
      const { first, other } = await twice(card);
      const covered = lit(first, 0.45, 0.4);
      const over: Cover[] = [
        { size: 70, colour: 0xf8f8f4 },
        { size: 70, colour: 0xf4f4f0 },
        { size: 70, colour: 0xeeeeea },
        { size: 70, colour: 0xe1e1dc },
        { size: 120, colour: 0xd89a86, isHard: true },
      ];
      for (const what of over) {
        const photo = cover(other.photo, other.corners, [0.47, 0.41], what);
        const filled = fillSpots(covered.photo, covered.corners, photo, other.corners);
        expect(filled, `${what.colour}`).toEqual({ problem: 'same_place' });
      }
    }
  });

  it('says that light is left when the second photo has a pale sheen there', async () => {
    const { first, other } = await twice({ look: 'dark' });
    const covered = lit(first, 0.45, 0.4);
    const sheen: Cover = { size: 60, colour: 0xffffff, much: 0.65 };
    const photo = cover(other.photo, other.corners, [0.45, 0.4], sheen);
    const filled = fillSpots(covered.photo, covered.corners, photo, other.corners);
    if ('problem' in filled) throw new Error(filled.problem);
    expect(filled.left).toHaveLength(1);
  });

  it('fixes one light, and says that the other one is still there', async () => {
    const { first, other } = await twice({});
    const covered = lit(lit(first, 0.3, 0.3, 55), 0.7, 0.7, 55);
    const filled = fillSpots(covered.photo, covered.corners, ...both(lit(other, 0.7, 0.7, 60)));
    if ('problem' in filled) throw new Error(filled.problem);
    expect(filled.left).toHaveLength(1);
    expect(filled.left[0]?.x).toBeCloseTo(0.7, 1);
  });
});
const both = ({ photo, corners }: Shot) => [photo, corners] as const;
