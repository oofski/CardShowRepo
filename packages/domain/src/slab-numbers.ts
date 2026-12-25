import { cleanCertNumber, type Grader, readSlabCode } from './slabs.ts';

export interface SlabNumber {
  grader: Grader;
  certNumber: string;
}

/** A slab number that was read in a photo. Whatever else a code says can be private, and is not kept. */
export interface FoundNumber {
  /** Only a link names its grader. A bare number does not. */
  grader: Grader | null;
  number: string;
  /** The names that phones use: qr_code, code_128, itf or code_39. */
  format: string;
  /** label = where slabs have their codes. photo = we do not know where in the photo the slab is. */
  place: 'label' | 'slab' | 'photo';
  /** In how many differently prepared copies of the photo it was read. */
  times: number;
}

/** undefined = not the number of a slab. */
export function readSlabNumber(text: string): Pick<FoundNumber, 'grader' | 'number'> | undefined {
  const read = readSlabCode(text);
  const isLink = /[/:]/.test(text);
  if ('grader' in read) return { grader: isLink ? read.grader : null, number: read.certNumber };
  return read.problem === 'grader_required' ? { grader: null, number: text.trim() } : undefined;
}

export type SideCheck = 'match' | 'differs' | 'unreadable';

/**
 * Compares the numbers in the photo of one side with the number of the item. A match proves the number,
 * and not that the slab is real. It says nothing about the photo of the other side either, which can show
 * another slab.
 */
export function checkSide(item: SlabNumber, found: readonly FoundNumber[]): SideCheck {
  if (found.some((one) => isOtherSlab(item, one))) return 'differs';
  const isMatch = found.some((one) => isSameNumber(item, one));
  const others = found.filter((one) => isOtherNumber(item, one));
  if (others.length === 0) return isMatch ? 'match' : 'unreadable';
  // With both numbers it is the sticker of a shop, or a forged label: a person has to look. Blur can change
  // digits, but it hardly ever gives the same wrong number twice.
  return !isMatch && others.some((one) => one.times > 1) ? 'differs' : 'unreadable';
}

export function isSameNumber(item: SlabNumber, { grader, number }: FoundNumber): boolean {
  const isGrader = grader === null || grader === item.grader;
  return isGrader && cleanCertNumber(item.grader, number) === item.certNumber;
}

/** The link in a QR code names one slab, and QR codes correct their own errors. */
function isOtherSlab(item: SlabNumber, found: FoundNumber): boolean {
  return found.grader !== null && found.place !== 'photo' && !isSameNumber(item, found);
}

function isOtherNumber(item: SlabNumber, found: FoundNumber): boolean {
  const { grader, number, format, place } = found;
  if (grader !== null || place !== 'label' || format === 'qr_code') return false;
  // Only of PSA do we know that the barcode holds the certificate number and nothing else.
  if (item.grader !== 'PSA' || cleanCertNumber('PSA', number) === undefined) return false;
  if (isSameNumber(item, found)) return false;
  // Glare can cut off an ITF code, which then gives a shorter number without an error.
  const digits = (value: string) => value.replace(/^0+/, '');
  return format !== 'itf' || !digits(item.certNumber).includes(digits(number));
}
