export const GRADERS = ['PSA', 'BGS', 'SGC', 'CGC', 'TAG'] as const;
export type Grader = (typeof GRADERS)[number];

/** The one form in which we store a certificate number. undefined = this grader has no such number. */
export function cleanCertNumber(grader: Grader, text: string): string | undefined {
  const cert = text.toUpperCase().replaceAll(/\s+/g, '');
  if (/^[0-]*$/.test(cert)) return undefined;
  switch (grader) {
    case 'PSA': {
      // Labels and barcodes put zeros in front of older, shorter numbers.
      const number = cert.replace(/^0+/, '');
      const isNumber = /^\d{7,10}$/.test(cert) && number.length <= 9;
      return isNumber ? number.padStart(8, '0') : undefined;
    }
    case 'BGS':
      return /^\d{7,10}$/.test(cert) ? cert.padStart(10, '0') : undefined;
    case 'SGC': {
      const [, main, rest] = /^(\d{7})(?:-?(\d{3}))?$/.exec(cert) ?? [];
      return rest === undefined ? main : `${main}-${rest}`;
    }
    case 'CGC':
      return /^\d{7,13}$/.test(cert) ? cert : undefined;
    case 'TAG':
      return /^[A-Z]\d{7}$/.test(cert) ? cert : undefined;
  }
}

/** The pages that show one slab. Other pages of these sites have numbers that are not certificates. */
const PAGES: { host: string; grader: Grader; path: RegExp }[] = [
  { host: 'psacard.com', grader: 'PSA', path: /^\/cert\/(\d+)(?:\/psa)?\/?$/i },
  { host: 'cgccards.com', grader: 'CGC', path: /^\/certlookup\/(\d+)\/?$/i },
  { host: 'taggrading.com', grader: 'TAG', path: /^\/card\/([a-z0-9]+)\/?$/i },
  { host: 'tagd.co', grader: 'TAG', path: /^\/([a-z0-9]+)\/?$/i },
];

export type SlabCode =
  | { grader: Grader; certNumber: string }
  | { problem: 'grader_required' | 'grader_differs' | 'not_a_cert' };

/**
 * Reads what a scanner found on a slab. A link names its grader. A bare number does not, because several
 * graders use 10 digits, so then the person has to choose. We never open the link.
 */
export function readSlabCode(text: string, chosen?: Grader): SlabCode {
  const code = text.trim();
  const isLink = /[/:]/.test(code);
  const found = isLink ? readLink(code) : undefined;
  if (isLink && found === undefined) return { problem: 'not_a_cert' };
  if (found !== undefined && chosen !== undefined && chosen !== found.grader) {
    return { problem: 'grader_differs' };
  }
  const grader = found?.grader ?? chosen ?? (/^[A-Z]\d{7}$/i.test(code) ? 'TAG' : undefined);
  if (grader === undefined) {
    const couldBe = /^\d{7,13}$|^\d{7}-\d{3}$/.test(code);
    return { problem: couldBe ? 'grader_required' : 'not_a_cert' };
  }
  const certNumber = cleanCertNumber(grader, found?.number ?? code);
  return certNumber === undefined ? { problem: 'not_a_cert' } : { grader, certNumber };
}

function readLink(code: string): { grader: Grader; number: string } | undefined {
  const link = /^https?:\/\//i.test(code) ? code : `https://${code}`;
  if (!URL.canParse(link)) return undefined;
  const { hostname, pathname, searchParams } = new URL(link);
  const isAt = (host: string) => hostname === host || hostname.endsWith(`.${host}`);
  if (isAt('beckett.com')) {
    // The same page shows BVG and BCCG slabs, which Beckett grades on other scales.
    const isBgs =
      /^\/grading\/card-lookup\/?$/i.test(pathname) &&
      searchParams.get('item_type')?.toUpperCase() === 'BGS';
    return isBgs ? { grader: 'BGS', number: searchParams.get('item_id') ?? '' } : undefined;
  }
  const page = PAGES.find((one) => isAt(one.host));
  const number = page?.path.exec(pathname)?.[1];
  return page === undefined || number === undefined ? undefined : { grader: page.grader, number };
}

/** From the highest down to 1, in halves. */
const numbersFrom = (highest: number) =>
  Array.from({ length: (highest - 1) * 2 + 1 }, (_, index) => String(highest - index / 2));
const PSA_QUALIFIERS = ['OC', 'ST', 'PD', 'OF', 'MK', 'MC'];
const AUTHENTIC = ['Authentic', 'Authentic Altered'];

/**
 * Every grade, best first. A word is only there when it changes the price: a BGS 10 Black Label is not a
 * 10 Pristine. Items and bids use the same texts, so a bid finds its items with a plain comparison.
 */
export const GRADES: Record<Grader, readonly string[]> = {
  PSA: [
    '10',
    '9',
    ...numbersFrom(8.5),
    ...[9, 8, 7, 6, 5, 4, 3, 2, 1].flatMap((n) => PSA_QUALIFIERS.map((word) => `${n} ${word}`)),
    ...AUTHENTIC,
  ],
  BGS: ['10 Black Label', '10 Pristine', ...numbersFrom(9.5), ...AUTHENTIC],
  SGC: ['10 Pristine', '10', ...numbersFrom(9.5), ...AUTHENTIC],
  CGC: ['10 Perfect', '10 Pristine', '10', '9.5 Gem Mint', ...numbersFrom(9.5), ...AUTHENTIC],
  TAG: ['10 Pristine', '10', '9', ...numbersFrom(8.5), 'Authentic'],
};

/** A copy in a slab. null = a copy without one. */
export interface Slab {
  grader: Grader;
  grade: string;
}

/**
 * How the page of a card puts its copies in order: by grader, the best grade first, those without a slab last.
 * The grades of two graders are never mixed, because a 9.5 of one is not a 9.5 of another.
 */
export function compareSlabs(a: Slab | null, b: Slab | null): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  const byGrader = GRADERS.indexOf(a.grader) - GRADERS.indexOf(b.grader);
  if (byGrader !== 0) return byGrader;
  const grades = GRADES[a.grader];
  return grades.indexOf(a.grade) - grades.indexOf(b.grade);
}

/** Words that only repeat what the number says. */
const REPEATS = /^(?:GEM|GM|(?:MT|MINT|NM|EX|EXCELLENT|VG|GOOD|GD)\+?|NEAR|VERY|FAIR|FR)$/;
const NAMES: Record<string, string> = {
  PRISTINE: 'Pristine',
  PRI: 'Pristine',
  'BLACK LABEL': 'Black Label',
  'BLACK LABEL PRISTINE': 'Black Label',
  'PRISTINE BLACK LABEL': 'Black Label',
  PERFECT: 'Perfect',
};

/**
 * Reads a grade as it is on the label, such as "GEM MT 10" or "NM-MT 8(OC)". undefined = no such grade, or
 * a word that we do not know. Then the person chooses, because a guess can be very wrong: in "AUTHENTIC
 * AUTO 10" only the autograph is a 10, and "PR 10" on an old SGC label is the worst grade.
 */
export function cleanGrade(grader: Grader, text: string): string | undefined {
  const words = text
    .toUpperCase()
    .replaceAll(/[()]/g, ' ')
    .replaceAll(/(?<=\d)(?=[A-Z])|(?<=[A-Z])(?=\d)|(?<=[A-Z+])-(?=[A-Z])/g, ' ')
    .replaceAll(/ - /g, ' ')
    .trim()
    .split(/\s+/);
  if (words[0] === grader) words.shift();
  const grade = readGrade(grader, words);
  return grade !== undefined && GRADES[grader].includes(grade) ? grade : undefined;
}

function readGrade(grader: Grader, words: string[]): string | undefined {
  const label = words.join(' ');
  if (/^(?:AUTHENTIC|AUTH|AU|A)$/.test(label)) return 'Authentic';
  if (/^(?:AUTHENTIC ALTERED|AA)$/.test(label)) return 'Authentic Altered';
  const numbers = words.filter((word) => /^\d{1,2}(?:\.\d)?$/.test(word));
  if (numbers.length !== 1) return undefined; // "9 AUTO 10" is two grades
  const number = String(Number(numbers[0]));
  const others = words.filter((word) => word !== numbers[0]);
  const name = others.filter((word) => !REPEATS.test(word)).join(' ');
  if (name === '') {
    // Before 2023 a Gem Mint of CGC was a 9.5, which is worth more than a Mint+ 9.5.
    const isGem = others.includes('GEM') || others.includes('GM');
    return number === '9.5' && grader === 'CGC' && isGem ? '9.5 Gem Mint' : number;
  }
  if (name === 'PR' || name === 'POOR') return number === '1' ? number : undefined;
  return `${number} ${NAMES[name] ?? name}`;
}

/** Where anyone can look the certificate up at the grader. SGC has only a form, so there it is the form. */
export function certPage(grader: Grader, certNumber: string): string {
  switch (grader) {
    case 'PSA':
      return `https://www.psacard.com/cert/${certNumber}`;
    case 'BGS':
      return `https://www.beckett.com/grading/card-lookup?item_type=BGS&item_id=${certNumber}`;
    case 'SGC':
      return 'https://www.gosgc.com/cert-code-lookup';
    case 'CGC':
      return `https://www.cgccards.com/certlookup/${certNumber}/`;
    case 'TAG':
      return `https://my.taggrading.com/card/${certNumber}`;
  }
}
