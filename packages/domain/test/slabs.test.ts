import { describe, expect, it } from 'vitest';

import {
  certPage,
  cleanGrade,
  compareSlabs,
  type Grader,
  GRADERS,
  GRADES,
  readSlabCode,
} from '../src/index.ts';

describe('the code on a slab', () => {
  it.each<[string, Grader | undefined, Grader, string]>([
    ['https://www.psacard.com/cert/142911085', undefined, 'PSA', '142911085'],
    ['HTTP://PSACARD.COM/CERT/12345678', undefined, 'PSA', '12345678'],
    ['https://www.psacard.com/cert/84512277/psa', undefined, 'PSA', '84512277'],
    ['0142911085', 'PSA', 'PSA', '142911085'],
    ['4440336', 'PSA', 'PSA', '04440336'],
    [
      'https://www.beckett.com/grading/card-lookup?item_id=0012286561&item_type=BGS',
      undefined,
      'BGS',
      '0012286561',
    ],
    ['5957409', 'BGS', 'BGS', '0005957409'],
    ['https://www.cgccards.com/certlookup/4123456001/', undefined, 'CGC', '4123456001'],
    ['https://www.psacard.com/cert/12345678?cert=87654321', undefined, 'PSA', '12345678'],
    ['tagd.co/y1267951', undefined, 'TAG', 'Y1267951'],
    ['https://my.taggrading.com/card/Y1267951', undefined, 'TAG', 'Y1267951'],
    ['F6396638', undefined, 'TAG', 'F6396638'],
    ['1234567890', 'SGC', 'SGC', '1234567-890'],
    ['1234567', 'SGC', 'SGC', '1234567'],
  ])('%j with grader %s', (text, chosen, grader, certNumber) => {
    expect(readSlabCode(text, chosen)).toEqual({ grader, certNumber });
  });

  it('needs the grader next to a bare number', () => {
    expect(readSlabCode('0012345678')).toEqual({ problem: 'grader_required' });
    expect(readSlabCode('1234567-890')).toEqual({ problem: 'grader_required' });
  });

  it('must agree with the chosen grader', () => {
    const code = readSlabCode('https://www.psacard.com/cert/84512277', 'BGS');
    expect(code).toEqual({ problem: 'grader_differs' });
  });

  it.each([
    'https://evil-psacard.com/cert/12345678',
    'https://psacard.com.evil.example/cert/12345678',
    'https://www.psacard.com@evil.example/cert/12345678',
    // Numbers on other pages of the same sites
    'https://www.psacard.com/pop',
    'https://www.psacard.com/spec/psa/9945149',
    'https://www.psacard.com/auctionprices/basketball-cards/set/player/10086330',
    'https://www.beckett.com/news/20251215',
    'https://www.beckett.com/grading/card-lookup?item_type=BCCG&item_id=1234567890',
    'https://www.cgccards.com/news/article/1234567/',
    'javascript://www.psacard.com/cert/12345678',
    'https://[',
    'hello',
    '',
    '123',
  ])('%j is not a certificate', (text) => {
    expect(readSlabCode(text)).toEqual({ problem: 'not_a_cert' });
  });

  it('is not a barcode of a box', () => {
    expect(readSlabCode('012345678905', 'PSA')).toEqual({ problem: 'not_a_cert' });
  });

  it.each(['PSA', 'BGS', 'SGC', 'CGC'] as const)('is not only zeros, for %s', (grader) => {
    expect(readSlabCode('0000000', grader)).toEqual({ problem: 'not_a_cert' });
  });
});

it.each<[Grader, string, string]>([
  ['PSA', '41852963', 'https://www.psacard.com/cert/41852963'],
  [
    'BGS',
    '0012286561',
    'https://www.beckett.com/grading/card-lookup?item_type=BGS&item_id=0012286561',
  ],
  ['SGC', '1234567-890', 'https://www.gosgc.com/cert-code-lookup'],
  ['CGC', '4123456001', 'https://www.cgccards.com/certlookup/4123456001/'],
  ['TAG', 'Y1267951', 'https://my.taggrading.com/card/Y1267951'],
])('the page of %s for %s is %s', (grader, certNumber, address) => {
  expect(certPage(grader, certNumber)).toBe(address);
  // The same address on a slab leads back to it. That of SGC is only a form.
  const slab = grader === 'SGC' ? { problem: 'not_a_cert' } : { grader, certNumber };
  expect(readSlabCode(address)).toEqual(slab);
});

describe('a grade', () => {
  it.each<[Grader, string, string | undefined]>([
    ['PSA', 'GEM MT 10', '10'],
    ['PSA', 'NM-MT+ 8.5', '8.5'],
    ['PSA', 'NM-MT 8(OC)', '8 OC'],
    ['PSA', 'PSA 9 MK', '9 MK'],
    ['PSA', '9.5', undefined], // PSA has no 9.5
    ['PSA', '10 OC', undefined],
    ['PSA', 'AUTHENTIC', 'Authentic'],
    ['PSA', '11', undefined],
    ['PSA', '9 AUTO 10', undefined],
    ['PSA', '10.0', '10'],
    ['BGS', 'GEM MINT 9.5', '9.5'],
    ['PSA', 'PSA10', '10'],
    ['PSA', 'PR 1', '1'],
    ['BGS', 'PRISTINE 10', '10 Pristine'],
    ['BGS', '10', undefined], // Pristine or Black Label: the seller has to say which
    ['BGS', 'Black Label 10', '10 Black Label'],
    ['SGC', '10 PRI', '10 Pristine'],
    ['SGC', 'GM 10', '10'],
    ['SGC', '98', undefined], // the old scale to 100
    ['CGC', 'Gem Mint 10', '10'],
    ['CGC', 'Mint+ 9.5', '9.5'],
    ['CGC', 'Gem Mint 9.5', '9.5 Gem Mint'],
    ['CGC', 'GM 9.5', '9.5 Gem Mint'],
    ['CGC', 'Perfect 10', '10 Perfect'],
    ['TAG', '9.5', undefined],
    // The number is there, but it is not the grade of the card.
    ['PSA', 'AUTHENTIC AUTO 10', undefined],
    ['PSA', 'PSA/DNA 10', undefined],
    ['PSA', 'CGC 10', undefined],
    ['PSA', '8 (OC) (ST)', undefined],
    ['PSA', 'NOT 10', undefined],
    ['BGS', 'BCCG 10', undefined],
    ['CGC', '10 PRIZM', undefined],
    ['SGC', 'PR 10', undefined], // Poor, on the old scale to 100
  ])('of %s %j is %s', (grader, text, grade) => {
    expect(cleanGrade(grader, text)).toBe(grade);
  });

  it.each(GRADERS)('of %s can be read back as we store it', (grader) => {
    expect(GRADES[grader].map((grade) => cleanGrade(grader, grade))).toEqual(GRADES[grader]);
  });
});

it('puts copies in order by grader and grade, and those without a slab last', () => {
  const inOrder = [
    ...GRADERS.flatMap((grader) => GRADES[grader].map((grade) => ({ grader, grade }))),
    null,
  ];
  expect(inOrder.toReversed().toSorted(compareSlabs)).toEqual(inOrder);
});
