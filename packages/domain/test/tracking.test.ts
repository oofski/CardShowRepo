import { describe, expect, it } from 'vitest';

import { cleanTrackingNumber, looksWrong, trackingUrl } from '../src/index.ts';

// Samples from github.com/jkeen/tracking_number_data (MIT). Each has a right check digit.
const VALID = {
  usps: [
    '9400111206206406260787',
    '9400 1112 0108 0805 4830 16',
    '9505 5110 6960 5048 6006 24',
    '92748931507708513018050063',
    '0307 1790 0005 2348 3741',
    'RB123456785US',
  ],
  ups: ['1Z5R89390357567127', '1Z410E7W0392751591', '1ZXX3150YW44070023'],
  fedex: ['986578788855', '0414 4176 0228 964', '9611020987654312345672'],
} as const;
const WRONG = {
  usps: ['9434611206206407667131', '0307 1790 0005 2348 3742', 'RB123456786US', '986578788855'],
  ups: ['1Z5R89390357567128', '2Z5R89390357567127', '9400111206206406260787'],
  fedex: ['996578788855', '5682 8361 0012 732', '1Z5R89390357567127'],
} as const;
const carriers = ['usps', 'ups', 'fedex'] as const;

describe('a tracking number', () => {
  it.each(carriers)('of %s only looks wrong with a wrong check digit or form', (carrier) => {
    const check = (typed: string) =>
      looksWrong(carrier, cleanTrackingNumber(carrier, typed) ?? 'refused');
    for (const typed of VALID[carrier]) expect([typed, check(typed)]).toEqual([typed, false]);
    for (const typed of WRONG[carrier]) expect([typed, check(typed)]).toEqual([typed, true]);
  });

  it('is saved without spaces, dashes and small letters', () => {
    expect(cleanTrackingNumber('ups', ' 1z 5r8-9390 357567127 ')).toBe('1Z5R89390357567127');
    // Nobody is refused because of a check digit, or a form that is new to us.
    expect(cleanTrackingNumber('ups', '1Z5R89390357567128')).toBe('1Z5R89390357567128');
    expect(cleanTrackingNumber('fedex', 'ABC-12345')).toBe('ABC12345');
  });

  it.each([
    ['420787459400111206206406260787', '9400111206206406260787'],
    ['(420) 78745-1234 9400 1112 0620 6406 2607 87', '9400111206206406260787'],
    [']C1420787459400111206206406260787', '9400111206206406260787'],
    ['42078745\u001D9400111206206406260787', '9400111206206406260787'],
    ['420752019505511069605048600624', '9505511069605048600624'],
    ['4207520192748931507708513018050063', '92748931507708513018050063'],
    // The last four of the ZIP look like the beginning of a longer number.
    ['4207520194019400111206206406260787', '9400111206206406260787'],
  ])('of a scanned USPS label loses the ZIP of the receiver: %s', (scanned, number) => {
    expect(cleanTrackingNumber('usps', scanned)).toBe(number);
    expect(cleanTrackingNumber('ups', scanned)).toBe(number); // someone chose the wrong carrier
  });

  it('of a scanned FedEx label loses the ZIP of the receiver too', () => {
    // 34 digits. 21334 is a part of where it goes.
    const number = cleanTrackingNumber('fedex', '1001921334250001000300779017972697');
    expect([number, looksWrong('fedex', number ?? '')]).toEqual(['779017972697', false]);
  });

  it.each(['', '   ', 'on its way', '1234567', `1Z${'0'.repeat(40)}`, 'https://ups.com/track?a=1'])(
    'is not this: %s',
    (typed) => {
      expect(cleanTrackingNumber('ups', typed)).toBeUndefined();
    },
  );

  it('has a page of its carrier', () => {
    const urls = carriers.map((carrier) => new URL(trackingUrl(carrier, '1Z99')));
    expect(urls.map((url) => url.protocol + url.hostname)).toEqual([
      'https:tools.usps.com',
      'https:www.ups.com',
      'https:www.fedex.com',
    ]);
    expect(urls.every((url) => url.search.endsWith('=1Z99'))).toBe(true);
  });
});
