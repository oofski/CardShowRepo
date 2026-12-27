import { GRADERS } from '@app/domain';
import { describe, expect, it } from 'vitest';

import {
  type Code,
  createAcceptor,
  gradersOf,
  otherSlab,
  understand,
} from '../src/capture/accept.ts';

const code = (format: string, text: string): Code => ({ format, text });
const link = code('QRCode', 'https://www.psacard.com/cert/12345678/psa');
const bare = code('Code128', '12345678');
const PSA = { what: 'slab', grader: 'PSA', certNumber: '12345678' };

describe('what counts as a slab', () => {
  it('a link of a grader counts at once', () => {
    expect(createAcceptor().read([link], 0, 'slab')).toEqual(PSA);
  });

  it('a bare number counts after three equal readings in a row', () => {
    const acceptor = createAcceptor();
    expect(acceptor.read([bare], 0, 'slab', 'PSA')).toBeUndefined();
    expect(acceptor.read([], 30, 'slab', 'PSA')).toBeUndefined(); // a picture that says nothing
    expect(acceptor.read([bare], 60, 'slab', 'PSA')).toBeUndefined();
    expect(acceptor.read([bare], 90, 'slab', 'PSA')).toEqual(PSA);
  });

  it('a number that was read wrong in between does not count, and starts the row again', () => {
    const acceptor = createAcceptor();
    const wrong = code('Code128', '12345670');
    const read = (one: Code, at: number) => acceptor.read([one], at, 'slab', 'PSA');
    expect([bare, bare, wrong, bare, bare].map((one, at) => read(one, at * 30))).toEqual(
      Array.from({ length: 5 }),
    );
    expect(read(bare, 150)).toEqual(PSA);
  });

  it('three readings that are far from each other are no row', () => {
    const acceptor = createAcceptor();
    for (const at of [0, 1_100, 2_200, 3_300]) {
      expect(acceptor.read([bare], at, 'slab', 'PSA')).toBeUndefined();
    }
  });

  it('two numbers on one label do not keep each other from counting', () => {
    const acceptor = createAcceptor();
    const both = [code('ITF', '87654321'), bare];
    acceptor.read(both, 0, 'slab', 'PSA');
    acceptor.read(both, 30, 'slab', 'PSA');
    expect(acceptor.read(both, 60, 'slab', 'PSA')).toMatchObject({ certNumber: '87654321' });
  });

  it('the same number twice in one picture is one reading', () => {
    const acceptor = createAcceptor();
    expect(acceptor.read([bare, bare, bare], 0, 'slab', 'PSA')).toBeUndefined();
  });

  it('a link wins over the grader that somebody has chosen', () => {
    expect(createAcceptor().read([bare, link], 0, 'slab', 'BGS')).toEqual(PSA);
  });

  it('a number without a grader comes without one, so that the page can ask', () => {
    const acceptor = createAcceptor();
    for (const at of [0, 30]) acceptor.read([bare], at, 'slab');
    expect(acceptor.read([bare], 60, 'slab')).toEqual({ what: 'slab', certNumber: '12345678' });
    expect(gradersOf('12345678', GRADERS)).toEqual(['PSA', 'BGS', 'CGC']);
    expect(gradersOf('A1234567', GRADERS)).toEqual(['TAG']);
  });
});

describe('the same slab', () => {
  it('counts again only after it was away for a second', () => {
    const acceptor = createAcceptor();
    const slab = acceptor.read([link], 0, 'slab');
    if (slab === undefined) throw new Error('Not read');
    acceptor.note(slab, 5_000); // typing its price took a while
    expect(acceptor.read([link], 5_500, 'slab')).toBeUndefined();
    expect(acceptor.read([link], 6_400, 'slab')).toBeUndefined(); // still there
    expect(acceptor.read([link], 7_500, 'slab')).toEqual(slab);
  });

  it('is the same by its code and by its barcode, also with the zeros in front of it', () => {
    const acceptor = createAcceptor();
    acceptor.note({ what: 'slab', grader: 'PSA', certNumber: '12345678' }, 0);
    const old = code('ITF', '0012345678');
    for (const at of [30, 60, 90, 120]) {
      expect(acceptor.read([old], at, 'slab')).toBeUndefined();
    }
  });

  it('does not hide the next one', () => {
    const acceptor = createAcceptor();
    acceptor.note({ what: 'slab', grader: 'PSA', certNumber: '87654321' }, 0);
    expect(acceptor.read([link], 30, 'slab')).toEqual(PSA);
  });
});

describe('what we do not understand', () => {
  it.each([
    ['QRCode', 'WIFI:T:WPA;S:Hall;P:secret-password;;'],
    ['QRCode', 'https://example.com/cert/12345678'],
    ['QRCode', 'https://www.psacard.com/pop/12345678'],
    ['QRCode', 'BEGIN:VCARD\nTEL:12345678\nEND:VCARD'],
    ['Code128', 'TICKET-2026'],
    // The tail of a longer number, as light on the label leaves it.
    ['ITF', '345678'],
    ['ITF', '2345678'],
    ['Code39', '123456'],
  ])('%s %s is nothing', (format, text) => {
    expect(understand(code(format, text), 'slab', 'PSA')).toBeUndefined();
    const acceptor = createAcceptor();
    for (const at of [0, 30, 60, 90]) {
      expect(acceptor.read([code(format, text)], at, 'slab', 'PSA')).toBeUndefined();
    }
  });
});

describe('sealed boxes', () => {
  const box = code('EAN13', '0012345678905');

  it('need three equal readings', () => {
    const acceptor = createAcceptor();
    expect([0, 30, 60].map((at) => acceptor.read([box], at, 'box'))).toEqual([
      undefined,
      undefined,
      { what: 'box', upc: '00012345678905' },
    ]);
  });

  it.each([
    ['EAN13', '0012345678905', '00012345678905'],
    ['UPCE', '01234565', '00012345000065'],
    ['ITF', '10012345678902', '10012345678902'],
    ['EAN8', '96385074', '00000096385074'],
  ])('%s %s has 14 digits', (format, text, upc) => {
    expect(understand(code(format, text), 'box')).toEqual({ what: 'box', upc });
  });

  it('a wrong digit at the end, the barcode of a slab and a link are none', () => {
    expect(understand(code('EAN13', '0012345678904'), 'box')).toBeUndefined();
    expect(understand(code('ITF', '96385074'), 'box')).toBeUndefined();
    expect(understand(link, 'box')).toBeUndefined();
  });
});

describe('the photo of a slab', () => {
  const slab = { grader: 'PSA', certNumber: '12345678' } as const;
  const other = code('QRCode', 'https://www.psacard.com/cert/87654321');

  it('shows another one only when a link says so', () => {
    expect(otherSlab([other], slab)).toEqual({ grader: 'PSA', certNumber: '87654321' });
    expect(otherSlab([other, link], slab)).toBeUndefined(); // two lie next to each other
    expect(otherSlab([link], { ...slab, grader: 'CGC' })).toEqual(slab);
    expect(otherSlab([code('Code128', '87654321')], slab)).toBeUndefined();
    expect(otherSlab([code('QRCode', 'https://example.com/12345679')], slab)).toBeUndefined();
    expect(otherSlab([other], { ...slab, certNumber: null })).toBeUndefined();
  });
});
