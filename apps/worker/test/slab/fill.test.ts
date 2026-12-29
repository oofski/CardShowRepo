import type { Corners } from '@app/domain';
import { fillSpots, findSpots, type Raster, readGrid, straighten } from '@app/slab';
import { describe, expect, it } from 'vitest';

import { type Card, photographScene, type Scene, shine } from './scenes.ts';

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
