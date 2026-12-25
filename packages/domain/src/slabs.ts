export const GRADERS = ['PSA', 'BGS', 'SGC', 'CGC', 'TAG'] as const;
export type Grader = (typeof GRADERS)[number];

/** The one form in which we store a certificate number. undefined = this grader has no such number. */
export function cleanCertNumber(grader: Grader, text: string): string | undefined {
  const cert = text.toUpperCase().replaceAll(/\s+/g, '');
  switch (grader) {
    case 'PSA': {
      // Labels and barcodes put zeros in front of older, shorter numbers.
      const number = cert.replace(/^0+/, '');
      return /^\d{7,10}$/.test(cert) && /^\d{1,9}$/.test(number)
        ? number.padStart(8, '0')
        : undefined;
    }
    case 'BGS':
      return /^\d{7,10}$/.test(cert) && !/^0+$/.test(cert) ? cert.padStart(10, '0') : undefined;
    case 'SGC':
      return /^\d{7}(?:-?\d{3})?$/.test(cert)
        ? cert.replace(/^(\d{7})-?(\d{3})$/, '$1-$2')
        : undefined;
    case 'CGC':
      return /^\d{7,13}$/.test(cert) ? cert : undefined;
    case 'TAG':
      return /^[A-Z]{1,2}\d{5,9}$/.test(cert) ? cert : undefined;
  }
}

const HOSTS: Record<string, Grader> = {
  'psacard.com': 'PSA',
  'beckett.com': 'BGS',
  'gosgc.com': 'SGC',
  'cgccards.com': 'CGC',
  'cgccards.uk': 'CGC',
  'taggrading.com': 'TAG',
  'tagd.co': 'TAG',
};
const CERT_PARAMETERS = new Set(['item_id', 'cert', 'certnumber', 'cert_number']);

export type SlabCode =
  | { grader: Grader; certNumber: string }
  | { problem: 'grader_required' | 'grader_differs' | 'not_a_cert' };

/**
 * Reads what a scanner found on a slab. A link names its grader. A bare number does not, because several
 * graders use 10 digits, so then the person has to choose. We never open the link.
 */
export function readSlabCode(text: string, chosen?: Grader): SlabCode {
  const code = text.trim();
  const link = /^https?:\/\//i.test(code)
    ? code
    : /^[a-z0-9.-]+\.[a-z]{2,}\//i.test(code)
      ? `https://${code}`
      : undefined;
  if (link !== undefined) return readLink(link, chosen);
  const grader = chosen ?? (/^[A-Z]\d{7}$/i.test(code) ? 'TAG' : undefined);
  if (grader === undefined) {
    return { problem: /^[\d-]{7,13}$/.test(code) ? 'grader_required' : 'not_a_cert' };
  }
  const certNumber = cleanCertNumber(grader, code);
  return certNumber === undefined ? { problem: 'not_a_cert' } : { grader, certNumber };
}

function readLink(link: string, chosen: Grader | undefined): SlabCode {
  if (!URL.canParse(link)) return { problem: 'not_a_cert' };
  const url = new URL(link);
  const host = Object.keys(HOSTS).find(
    (name) => url.hostname === name || url.hostname.endsWith(`.${name}`),
  );
  const grader = host === undefined ? undefined : HOSTS[host];
  if (grader === undefined) return { problem: 'not_a_cert' };
  if (chosen !== undefined && chosen !== grader) return { problem: 'grader_differs' };
  const parameters = [...url.searchParams]
    .filter(([name]) => CERT_PARAMETERS.has(name.toLowerCase()))
    .map(([, value]) => value);
  for (const part of [...parameters, ...url.pathname.split('/').reverse()]) {
    const certNumber = cleanCertNumber(grader, part);
    if (certNumber !== undefined) return { grader, certNumber };
  }
  return { problem: 'not_a_cert' };
}

/** From 10 down to 1 in halves. */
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

/** Reads a grade as it is on the label, such as "GEM MT 10" or "NM-MT 8(OC)". undefined = no such grade. */
export function cleanGrade(grader: Grader, text: string): string | undefined {
  const label = text
    .toUpperCase()
    .replaceAll(/\b(?:PSA|BGS|SGC|CGC|TAG)\b|[()]/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
  const grade = readGrade(grader, label);
  return grade !== undefined && GRADES[grader].includes(grade) ? grade : undefined;
}

function readGrade(grader: Grader, label: string): string | undefined {
  const [first, ...others] = label.match(/\d+(?:\.\d+)?/g) ?? [];
  if (first === undefined) {
    if (/\bALTERED\b|^AA$/.test(label)) return 'Authentic Altered';
    return /^(?:AUTHENTIC|AUTH|AU|A)$/.test(label) ? 'Authentic' : undefined;
  }
  if (others.length > 0) return undefined; // "9 AUTO 10" is two grades
  const number = String(Number(first));
  const qualifier = /(?<=[\d\s])(?:OC|ST|PD|OF|MK|MC)$/.exec(label)?.[0];
  if (grader === 'PSA' && qualifier !== undefined) return `${number} ${qualifier}`;
  if (number === '10') {
    if (label.includes('BLACK')) return '10 Black Label';
    if (label.includes('PERFECT')) return '10 Perfect';
    // Beckett calls its plain 10 Pristine. Its Gem Mint is 9.5.
    if (label.includes('PRI') || grader === 'BGS') return '10 Pristine';
  }
  if (number === '9.5' && grader === 'CGC' && label.includes('GEM')) return '9.5 Gem Mint';
  return number;
}
