import { describe, expect, it } from 'vitest';

import { checkSide, type FoundNumber, type Grader, readSlabNumber } from '../src/index.ts';

const item = (certNumber: string, grader: Grader = 'PSA') => ({ grader, certNumber });
const ITEM = item('172129604');
/** What a photo gives for a code with this text. */
function found(
  format: string,
  text: string,
  { times = 1, place = 'label' }: Partial<FoundNumber> = {},
): FoundNumber[] {
  const read = readSlabNumber(text);
  return read === undefined ? [] : [{ ...read, format, times, place }];
}
const link = (certNumber: string, place: FoundNumber['place'] = 'label') =>
  found('qr_code', `https://www.psacard.com/cert/${certNumber}`, { place });

describe('the number in a photo', () => {
  it.each<[string, ReturnType<typeof item>, FoundNumber[]]>([
    ['a link', ITEM, link('172129604')],
    ['a link anywhere in the photo', ITEM, link('172129604', 'photo')],
    ['a barcode', ITEM, found('code_128', '172129604')],
    ['a barcode with a zero in front', ITEM, found('itf', '0172129604')],
    ['a barcode of Beckett', item('0012286561', 'BGS'), found('itf', '0012286561')],
    ['a link of TAG', item('Y1267951', 'TAG'), found('qr_code', 'https://tagd.co/y1267951')],
    [
      'the right link next to a number of the shop',
      ITEM,
      [...link('172129604'), ...found('qr_code', '20240117', { times: 2 })],
    ],
    [
      'the right link next to a barcode on the card',
      ITEM,
      [...link('172129604'), ...found('code_128', '900123456', { times: 2, place: 'slab' })],
    ],
  ])('matches with %s', (_, slab, numbers) => {
    expect(checkSide(slab, numbers)).toBe('match');
  });

  it.each<[string, ReturnType<typeof item>, FoundNumber[]]>([
    ['the link of another slab', ITEM, link('172129605')],
    ['a second slab in the picture', ITEM, [...link('172129604'), ...link('84512277', 'slab')]],
    ['the link of another grader', item('0172129604', 'BGS'), link('172129604')],
    ['another barcode, read twice', ITEM, found('code_128', '172129605', { times: 2 })],
    // One digit too many is the easiest mistake when typing.
    ['a shorter barcode', ITEM, found('code_128', '17212960', { times: 2 })],
  ])('differs with %s', (_, slab, numbers) => {
    expect(checkSide(slab, numbers)).toBe('differs');
  });

  // A person has to look, but nobody is blocked for good.
  it.each<[string, ReturnType<typeof item>, FoundNumber[]]>([
    ['nothing', ITEM, []],
    ['another barcode that was read only once', ITEM, found('code_128', '172129605')],
    ['a barcode that glare can have cut off', ITEM, found('itf', '17212960', { times: 3 })],
    ['another slab somewhere in the photo', ITEM, link('84512277', 'photo')],
    [
      'a link to a site that only looks right',
      ITEM,
      found('qr_code', 'https://evil-psacard.com/cert/172129604'),
    ],
    [
      'the right number and another one',
      ITEM,
      [...link('172129604'), ...found('code_128', '58001864', { times: 2 })],
    ],
    [
      'a barcode of a grader whose barcodes we do not know',
      item('4123456001', 'CGC'),
      found('code_128', '204123456001', { times: 2 }),
    ],
  ])('is not certain with %s', (_, slab, numbers) => {
    expect(checkSide(slab, numbers)).toBe('unreadable');
  });

  it.each([
    'WIFI:S:home;T:WPA;P:secret;;',
    'BEGIN:VCARD\nTEL:+15551234567\nEND:VCARD',
    'tel:+15551234567',
    'https://example.com/ticket/12345678',
    '12345678\0secret',
    'https://www.psacard.com/pop/12345678?token=secret',
  ])('is never another text, such as %j', (text) => {
    expect(readSlabNumber(text)).toBeUndefined();
  });

  it('comes without the rest of a link', () => {
    const read = readSlabNumber('https://www.psacard.com/cert/84512277?u=me#x');
    expect(read).toEqual({ grader: 'PSA', number: '84512277' });
  });
});
