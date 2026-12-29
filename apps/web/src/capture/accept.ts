import {
  checkSide,
  cleanCertNumber,
  cleanUpc,
  type FoundNumber,
  type Grader,
  isSameNumber,
  readSlabCode,
  readSlabNumber,
} from '@app/domain';

import { GONE_MS, PICTURE_MS, SAME_TIMES } from './settings.ts';

/** What the reader found in a picture. The text can be anything, also the password of a Wi-Fi. */
export interface Code {
  /** As the reader names it: QRCode, Code128, Code39, ITF, EAN13, UPCE and so on. */
  format: string;
  text: string;
}

export type Scanned =
  /** Without a grader when the number does not say which one it is. */
  { what: 'slab'; grader?: Grader; certNumber: string } | { what: 'box'; upc: string };

const isLink = (text: string) => /[/:]/.test(text);

/**
 * What a code means. Undefined for all that we do not know, and then nobody may show, keep, send or report its text.
 * `chosen`: the grader of the slabs on this table, for a number that names none. A link always says it itself.
 */
export function understand(
  { format, text }: Code,
  what: Scanned['what'],
  chosen?: Grader,
): Scanned | undefined {
  const isOldBarcode = format === 'ITF';
  if (what === 'box') {
    // On boxes and cases it has 14 digits. A shorter one is from something else.
    const upc = isOldBarcode && text.length !== 14 ? undefined : cleanUpc(text, format === 'UPCE');
    return upc === undefined ? undefined : { what, upc };
  }
  // Light on the label cuts it short, and what is left still looks like a number.
  if (isOldBarcode && (text.length < 8 || text.length % 2 === 1)) return undefined;
  const code = readSlabCode(text, isLink(text) ? undefined : chosen);
  if ('grader' in code) return { what, ...code };
  return code.problem === 'grader_required' ? { what, certNumber: text.trim() } : undefined;
}

/**
 * The same for the code, the barcode and the number of one slab as cleanCertNumber() gives it. Only some of them have the
 * zeros in front, and the barcode of SGC has no hyphen.
 */
const keyOf = (scanned: Scanned) =>
  scanned.what === 'box' ? scanned.upc : scanned.certNumber.replace('-', '').replace(/^0+/, '');

/**
 * Decides which reading counts: a link of a grader at once, and a bare number when it was read three times in a row. A
 * slab that was dealt with counts again only after it was away for a second.
 */
export function createAcceptor() {
  /** How often each number of the last picture was read in a row. Pictures without one do not count. */
  let row = { times: new Map<string, number>(), at: -Infinity };
  /** What was dealt with and may still lie there, and for how many milliseconds no picture has shown it. */
  const done = new Map<string, number>();
  let lastAt = -Infinity;

  function forgetWhatIsAway(found: ReadonlyMap<string, unknown>, now: number): void {
    const passed = Math.min(PICTURE_MS, now - lastAt);
    lastAt = now;
    for (const [key, away] of done) {
      if (found.has(key)) done.set(key, 0);
      else if (away + passed > GONE_MS) done.delete(key);
      else done.set(key, away + passed);
    }
  }
  return {
    /** All codes of one picture. `now` in milliseconds, by any clock. */
    read(
      codes: readonly Code[],
      now: number,
      what: Scanned['what'],
      chosen?: Grader,
    ): Scanned | undefined {
      const found = new Map<string, { scanned: Scanned; isSure: boolean }>();
      for (const code of codes) {
        const scanned = understand(code, what, chosen);
        if (scanned === undefined) continue;
        const isSure = what === 'slab' && isLink(code.text);
        const key = keyOf(scanned);
        if (isSure || !found.has(key)) found.set(key, { scanned, isSure });
      }
      forgetWhatIsAway(found, now);
      if (found.size === 0) return undefined;
      const before = now - row.at > GONE_MS ? undefined : row.times;
      const times = new Map([...found.keys()].map((key) => [key, (before?.get(key) ?? 0) + 1]));
      row = { times, at: now };
      for (const [key, { scanned, isSure }] of found) {
        if (!done.has(key) && (isSure || (times.get(key) ?? 0) >= SAME_TIMES)) return scanned;
      }
      return undefined;
    },
    /** This one is added or put aside. It can still lie in front of the camera. */
    note(scanned: Scanned): void {
      done.set(keyOf(scanned), 0);
      row = { times: new Map(), at: -Infinity };
    },
  };
}

/** The graders that have numbers like this one. */
export const gradersOf = (certNumber: string, all: readonly Grader[]): Grader[] =>
  all.filter((grader) => cleanCertNumber(grader, certNumber) !== undefined);

/** As the server calls them, which has the same rule. */
const FORMATS: Record<string, string> = {
  QRCode: 'qr_code',
  Code128: 'code_128',
  Code39: 'code_39',
  ITF: 'itf',
};
const numbersIn = ({ format, text }: Code): FoundNumber[] => {
  const number = readSlabNumber(text);
  // The phone looks at a photo only once, and all that follows is a question.
  return number ? [{ ...number, format: FORMATS[format] ?? '', place: 'label', times: 2 }] : [];
};

/** What a photo shows when that is another slab than it should be, for a sentence. */
export function otherSlab(
  codes: readonly Code[],
  { grader, certNumber }: { grader: Grader; certNumber: string | null },
): string | undefined {
  if (certNumber === null) return undefined;
  const slab = { grader, certNumber };
  const found = codes.flatMap(numbersIn);
  // Two slabs can lie next to each other.
  if (found.some((one) => isSameNumber(slab, one))) return undefined;
  const other = found.find((one) => checkSide(slab, [one]) === 'differs');
  if (other === undefined) return undefined;
  // Only a link says whose number it is.
  return other.grader
    ? `${other.grader} ${other.number}`
    : `the number ${cleanCertNumber(grader, other.number)}`;
}
