import { checkSide, type SlabNumber } from '@app/domain';
import { describe, expect, it } from 'vitest';

import { readPhoto, readPlate } from '../../src/photos/slab/check-plate.ts';
import type { Raster } from '../../src/photos/slab/geometry.ts';
import { code, draw, plain, type Shape } from './draw.ts';

const ITEM: SlabNumber = { grader: 'PSA', certNumber: '84512277' };
const LINK = 'https://www.psacard.com/cert/84512277';
const onLabel = code({ type: 'qrcode', text: LINK, x: 850, y: 60 });

function plate(...shapes: Shape[]): Raster {
  const picture = plain(1200, 1980, 0xb9a88f);
  draw(picture, shapes);
  return picture;
}
/** Turned by 180 degrees. */
function turned({ data, ...raster }: Raster): Raster {
  const result = new Uint8Array(data.length);
  for (let at = 0; at < data.length; at += 1) {
    result[data.length - 3 * Math.floor(at / 3) - 3 + (at % 3)] = data[at] ?? 0;
  }
  return { ...raster, data: result };
}

describe('the numbers on a slab', () => {
  it('are those of the label, not those on the card', async () => {
    const card = code({ type: 'code128', text: '900123456', x: 200, y: 1700 });
    const { numbers, isUpsideDown } = await readPlate(ITEM, plate(...onLabel, ...card));
    expect([checkSide(ITEM, numbers), isUpsideDown]).toEqual(['match', false]);
  });

  it('show when the slab is upside down', async () => {
    const picture = turned(plate(...onLabel));
    for (const [item, check] of [
      [ITEM, 'match'],
      [{ ...ITEM, certNumber: '84512278' }, 'differs'],
    ] as const) {
      const { numbers, isUpsideDown } = await readPlate(item, picture);
      expect([checkSide(item, numbers), isUpsideDown]).toEqual([check, true]);
    }
    // Also before the seller has given a number.
    expect(await readPlate(null, picture)).toMatchObject({ isUpsideDown: true });
  });

  it('do not turn the slab because of a sticker', async () => {
    const sticker = code({ type: 'code128', text: '58001864', x: 200, y: 1_750 });
    const link = code({ type: 'qrcode', text: LINK, x: 100, y: 1_700, module: 4 });
    // Before the seller has given a number, and with a second code of the slab at the bottom.
    for (const shapes of [sticker, link]) {
      const { isUpsideDown } = await readPlate(null, plate(...onLabel, ...shapes));
      expect(isUpsideDown).toBe(false);
    }
    expect(await readPlate(null, plate(...sticker))).toMatchObject({ isUpsideDown: false });
  });

  it('turn a slab by its link, and not by a sticker with the same number', async () => {
    const sticker = code({ type: 'code128', text: ITEM.certNumber, x: 200, y: 1_750 });
    // The sticker is at the bottom of the slab, so it is at the top of the photo.
    const { isUpsideDown } = await readPlate(ITEM, turned(plate(...onLabel, ...sticker)));
    expect(isUpsideDown).toBe(true);
    expect(await readPlate(ITEM, plate(...sticker))).toMatchObject({ isUpsideDown: true });
  });

  it('come without the other texts in the photo, which can be private', async () => {
    const wifi = code({ type: 'qrcode', text: 'WIFI:S:home;P:secret;;', x: 100, y: 900 });
    const picture = plate(...onLabel, ...wifi);
    const { numbers } = await readPlate(ITEM, picture);
    for (const found of [numbers, await readPhoto(ITEM, picture)]) {
      expect(found).toMatchObject([{ grader: 'PSA', number: '84512277', format: 'qr_code' }]);
    }
  });

  it('stay certain when the seller changes the number of the item', async () => {
    const barcode = code({ type: 'code128', text: '84512277', x: 200, y: 100 });
    const { numbers } = await readPlate(ITEM, plate(...barcode));
    expect(checkSide(ITEM, numbers)).toBe('match');
    expect(checkSide({ ...ITEM, certNumber: '84512278' }, numbers)).toBe('differs');
  });
});
