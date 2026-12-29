import { cleanCertNumber, GRADERS } from '@app/domain';
import { describe, expect, it } from 'vitest';

import {
  type Code,
  createAcceptor,
  gradersOf,
  otherSlab,
  type Scanned,
  understand,
} from '../src/capture/accept.ts';

const code = (format: string, text: string): Code => ({ format, text });
const link = code('QRCode', 'https://www.psacard.com/cert/12345678/psa');
const bare = code('Code128', '12345678');
const PSA: Scanned = { what: 'slab', grader: 'PSA', certNumber: '12345678' };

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
  const PICTURE_MS = 50;
  /** A slab that is added, with the pictures of the camera that come after it. */
  function add(scanned: Scanned = PSA) {
    const acceptor = createAcceptor();
    acceptor.note(scanned);
    let now = 10_000;
    /** The same picture for so long. Gives the first slab or box that counts in it. */
    const see = (codes: Code[], forMs: number, every = PICTURE_MS): Scanned | undefined => {
      for (const until = now + forMs; now < until;) {
        now += every;
        const found = acceptor.read(codes, now, scanned.what);
        if (found) return found;
      }
      return undefined;
    };
    /** The reader has something else to do, or nobody holds the phone. */
    const rest = (forMs: number) => {
      now += forMs;
    };
    return { acceptor, see, rest };
  }

  it('counts again only after it was away for a second', () => {
    const { see } = add();
    expect(see([link], 5_000)).toBeUndefined(); // it still lies there
    expect(see([], 900)).toBeUndefined();
    expect(see([link], 5_000)).toBeUndefined();
    expect(see([], 1_200)).toBeUndefined();
    expect(see([link], PICTURE_MS)).toEqual(PSA);
  });

  it('is not away while the reader rests, however long that is', () => {
    const { see, rest } = add();
    rest(60_000); // front and back were photographed
    expect(see([link], PICTURE_MS)).toBeUndefined();
    // A picture says nothing before the rest, and another one after it. It was there all the time.
    expect(see([], PICTURE_MS)).toBeUndefined();
    rest(60_000);
    expect(see([], PICTURE_MS)).toBeUndefined();
    expect(see([link], 5_000)).toBeUndefined();
  });

  it('is not away on a slow phone that does not find its code in each picture', () => {
    const { see } = add();
    for (let round = 0; round < 5; round += 1) {
      expect(see([], 2_600, 1_300)).toBeUndefined();
      expect(see([link], 1_300, 1_300)).toBeUndefined();
    }
  });

  it('does not count again because another one lies next to it', () => {
    const next = code('QRCode', 'https://www.psacard.com/cert/87654321');
    const { acceptor, see } = add();
    const other = see([link, next], 1_000);
    expect(other).toMatchObject({ certNumber: '87654321' });
    if (other) acceptor.note(other);
    expect(see([link, next], 10_000)).toBeUndefined();
    // One of them is taken away, and comes back.
    expect(see([next], 1_200)).toBeUndefined();
    expect(see([link, next], PICTURE_MS)).toEqual(PSA);
  });

  it('is the same by its code and by its barcode, also with the zeros in front of it', () => {
    expect(add().see([code('ITF', '0012345678')], 5_000)).toBeUndefined();
  });

  it.each([
    ['PSA', '0041852963', '41852963'],
    ['BGS', '12345678', '0012345678'],
    // Its barcode has no hyphen.
    ['SGC', '1234567890', '1234567-890'],
    ['SGC', '0000123456', '0000123-456'],
    ['SGC', '1234567-890', '1234567-890'],
    ['CGC', '4123456001', '4123456001'],
  ] as const)(
    'is the same when somebody has said that %s graded %s',
    (grader, text, certNumber) => {
      expect(cleanCertNumber(grader, text)).toBe(certNumber);
      const { see } = add({ what: 'slab', grader, certNumber });
      expect(see([code('Code128', text)], 5_000)).toBeUndefined();
      expect(see([], 1_200)).toBeUndefined();
      expect(see([code('Code128', text)], 1_000)).toEqual({ what: 'slab', certNumber: text });
    },
  );

  it('does not hide the next one', () => {
    const { see } = add({ what: 'slab', grader: 'PSA', certNumber: '87654321' });
    expect(see([link], PICTURE_MS)).toEqual(PSA);
  });

  it('nor does a box count twice', () => {
    const { see, rest } = add({ what: 'box', upc: '00012345678905' });
    const box = code('EAN13', '0012345678905');
    rest(60_000);
    expect(see([box], 5_000)).toBeUndefined();
    expect(see([], 1_200)).toBeUndefined();
    expect(see([box], 1_000)).toEqual({ what: 'box', upc: '00012345678905' });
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

  it('shows another one when a link says so', () => {
    expect(otherSlab([other], slab)).toBe('PSA 87654321');
    expect(otherSlab([other, link], slab)).toBeUndefined(); // two lie next to each other
    expect(otherSlab([link], { ...slab, grader: 'CGC' })).toBe('PSA 12345678');
    expect(otherSlab([code('QRCode', 'https://example.com/12345679')], slab)).toBeUndefined();
    expect(otherSlab([other], { ...slab, certNumber: null })).toBeUndefined();
  });

  it('shows another one when its label has only a barcode', () => {
    expect(otherSlab([code('Code128', '87654321')], slab)).toBe('the number 87654321');
    expect(otherSlab([code('ITF', '0087654321')], slab)).toBe('the number 87654321');
    // The right number is there too, so the other one is next to it, or from the shop.
    expect(otherSlab([code('Code128', '87654321'), bare], slab)).toBeUndefined();
    expect(otherSlab([code('Code128', '87654321'), link], slab)).toBeUndefined();
    expect(otherSlab([code('ITF', '0012345678')], slab)).toBeUndefined();
  });

  it('says nothing about a number that can mean something else', () => {
    // Light on the label cuts an old barcode short.
    const long = { grader: 'PSA', certNumber: '172129604' } as const;
    expect(otherSlab([code('ITF', '17212960')], long)).toBeUndefined();
    expect(otherSlab([code('Code128', '17212960')], long)).toBe('the number 17212960');
    // Nobody knows what the barcodes of other graders say.
    expect(otherSlab([code('Code128', '87654321')], { ...slab, grader: 'CGC' })).toBeUndefined();
    expect(otherSlab([code('QRCode', '87654321')], slab)).toBeUndefined();
    expect(otherSlab([code('Code128', 'TICKET-2026')], slab)).toBeUndefined();
  });
});
