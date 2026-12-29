import type { Corners } from '@app/domain';
import { straighten } from '@app/slab';
import { describe, expect, it } from 'vitest';

import { findSlab } from '../../src/photos/slab/find-slab.ts';
import { farthest, type Ground, photographScene, type Scene } from './scenes.ts';

/** 0.6 mm of the card. */
const RIGHT = 9;
async function look(scene: Scene) {
  const { photo, corners } = await photographScene(scene);
  const found = await findSlab(photo, 'card');
  return { photo, corners, found, off: farthest(found?.corners, corners) };
}

/** How far a side of the outline lies inside of the card, in pixels. */
function cutOf(found: Corners | undefined, right: Corners): number {
  if (found === undefined) return 0;
  const sides = right.map(([x, y], i) => {
    const [u, v] = right[(i + 1) % 4] ?? [x, y];
    const length = Math.hypot(u - x, v - y);
    const deep = ([p, q]: readonly [number, number]) =>
      ((q - y) * (u - x) - (p - x) * (v - y)) / length;
    return (deep(found[i] ?? [x, y]) + deep(found[(i + 1) % 4] ?? [x, y])) / 2;
  });
  return Math.max(...sides);
}

describe('a card in plastic', () => {
  const inHand = { hasFingers: true, turn: 3, forward: 5, side: -4 } as const;
  const both = ['sleeve', 'toploader'] as const;

  it('is found in a sleeve and a toploader, in the hand, in front of a full desk', async () => {
    const scenes: Scene[] = [
      { ...inHand, ground: 'dark desk', card: { look: 'dark' }, cases: both, seed: 11 },
      { ...inHand, ground: 'dark desk', card: { look: 'colours' }, cases: both, seed: 12 },
      { ...inHand, ground: 'desk', card: { look: 'light' }, cases: both, seed: 13 },
      { ...inHand, ground: 'desk', card: { border: 0xf1f0ea }, cases: both, seed: 14 },
      { ...inHand, ground: 'desk', card: {}, cases: ['toploader'], seed: 15 },
    ];
    for (const scene of scenes) {
      const { found, off } = await look(scene);
      const { seed } = scene;
      const doubts = found?.doubts;
      expect({ seed, isRight: off < RIGHT, doubts }).toEqual({ seed, isRight: true, doubts: [] });
    }
  });

  it('is found on a table: the band between two outlines looks like the table', async () => {
    const scenes: Scene[] = [
      { ground: 'wood', card: { border: 0xf1f0ea }, cases: ['toploader'], seed: 21, turn: -6 },
      { ground: 'green', card: {}, cases: ['toploader'], seed: 22, forward: 8 },
      { ground: 'black', card: { border: 0xf1f0ea }, cases: ['toploader'], seed: 23 },
      { ground: 'grey', card: {}, cases: both, seed: 24, side: 6 },
    ];
    for (const scene of scenes) {
      const { off } = await look(scene);
      expect({ scene, isRight: off < RIGHT }).toEqual({ scene, isRight: true });
    }
  });
});

describe('the border of a card', () => {
  const near = { white: 0xeeede8, black: 0x18191b, grey: 0x84868c, green: 0x23684a } as const;

  it('is never cut away, also when it has nearly the colour of the table', async () => {
    for (const ground of ['white', 'black', 'grey', 'green'] as const) {
      for (const [index, wide] of [0.03, 0.045, 0.06].entries()) {
        const seed = 31 + index;
        const scene: Scene = { ground, card: { border: near[ground], wide }, seed, turn: 2 };
        const { found, corners, off } = await look(scene);
        // The shadow can be in it, and not more.
        const isWhole = cutOf(found?.corners, corners) < RIGHT && off < 20;
        expect({ ground, wide, isWhole }).toEqual({ ground, wide, isWhole: true });
      }
    }
  });

  it('stays in a toploader, too', async () => {
    const grounds: Ground[] = ['wood', 'dark desk', 'desk'];
    for (const [index, ground] of grounds.entries()) {
      const card = { border: index === 0 ? 0x17171a : 0xf1f0ea };
      const scene: Scene = { ground, card, cases: ['toploader'], seed: 41 + index };
      const { found, corners } = await look(scene);
      const isWhole = cutOf(found?.corners, corners) < RIGHT;
      expect({ ground, isWhole }).toEqual({ ground, isWhole: true });
    }
  });
});

describe('an outline that could be a case', () => {
  it('is never sure when the border has the colour of the table: somebody has to look', async () => {
    const scenes: Scene[] = [
      { ground: 'white', card: { border: 0xf0efe9 }, cases: ['sleeve'] },
      { ground: 'black', card: { border: 0x1e1e20 }, cases: ['sleeve'] },
      { ground: 'dark desk', card: { border: 0x1e1e20 }, cases: ['toploader'] },
      { hasFingers: true, ground: 'dark desk', card: { border: 0x1e1e20 }, cases: ['sleeve'] },
    ];
    for (const scene of scenes) {
      for (const seed of [61, 62, 63]) {
        const { found, off } = await look({ ...scene, seed, turn: 3, forward: 4 });
        const isFine = off < RIGHT || found?.isSure !== true;
        expect({ scene, seed, isFine }).toEqual({ scene, seed, isFine: true });
      }
    }
  });

  it('is no doubt about a white card without a case on a white table', async () => {
    for (const seed of [64, 65, 66]) {
      const { found, off } = await look({ ground: 'white', card: { border: 0xf0efe9 }, seed });
      const isRight = off < RIGHT;
      expect({ seed, isRight, doubts: found?.doubts }).toEqual({ seed, isRight: true, doubts: [] });
    }
  });
});

describe('the straight card', () => {
  it('has nothing of the table along its edge', async () => {
    const { photo, found } = await look({ ground: 'green', card: { border: 0xf4f3ee }, seed: 51 });
    expect(found).toBeDefined();
    if (found === undefined) return;
    const { data, width, height } = straighten(photo, found.corners, 'card');
    const darkest = (x: number, y: number) =>
      Math.min(...data.subarray((y * width + x) * 3, (y * width + x) * 3 + 3));
    let least = 255;
    // Not at the corners, where the photo itself is soft.
    for (let y = 30; y < height - 30; y += 1) {
      least = Math.min(least, darkest(1, y), darkest(width - 2, y));
    }
    for (let x = 30; x < width - 30; x += 1) {
      least = Math.min(least, darkest(x, 1), darkest(x, height - 2));
    }
    expect(least).toBeGreaterThan(120); // the green of the table has 30
  });
});
