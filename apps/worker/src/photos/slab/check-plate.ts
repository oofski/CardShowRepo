import {
  checkSide,
  type FoundNumber,
  isSameNumber,
  readSlabNumber,
  type SlabNumber,
} from '@app/domain';

import type { Raster } from './geometry.ts';
import { type Code, type Preparation, readCodes } from './read-codes.ts';

/** The label is in the top part of every slab. A bit more than the 18% of the specification. */
const LABEL = 0.22;
/** For blurred photos. These copies only exist while we read them. */
const SHARPENED: Preparation[] = [
  { scale: 2, sharpen: 3 },
  { scale: 1.5, sharpen: 2 },
];

/** The item, or null for the grader and number when they are not known yet. */
type Item = SlabNumber | null;
const isClear = (item: Item, found: readonly FoundNumber[]) =>
  item === null ? found.length > 0 : checkSide(item, found) !== 'unreadable';

/** Reads the numbers on a straightened side, until it is clear whether they are those of the item. */
export async function readPlate(
  item: Item,
  plate: Raster,
  areCornersSet = false,
): Promise<{ numbers: FoundNumber[]; isUpsideDown: boolean }> {
  const codes = await readCodes(plate);
  const isUpsideDown = isLabelAtBottom(areCornersSet ? null : item, codes);
  const isOnLabel = ({ y }: Code) => (isUpsideDown ? y > 1 - LABEL : y < LABEL);
  const numbers: FoundNumber[] = [];
  add(numbers, codes, (code) => (isOnLabel(code) ? 'label' : 'slab'));

  const height = Math.round(plate.height * LABEL);
  const top = isUpsideDown ? plate.height - height : 0;
  const label = { left: 0, top, width: plate.width, height };
  for (const preparation of SHARPENED) {
    if (isClear(item, numbers)) break;
    add(numbers, await readCodes(plate, preparation, label), () => 'label');
  }
  return { numbers: trustOwn(item, numbers), isUpsideDown };
}

/**
 * Cards and stickers have codes too. So only a link to a slab tells where the label is. Without one it is
 * the number of the item, but not when a person has set the corners: it can be on a sticker of theirs.
 */
function isLabelAtBottom(item: Item, codes: readonly Code[]): boolean {
  const read = codes.flatMap(({ text, y }) => {
    const number = readSlabNumber(text);
    return number === undefined
      ? []
      : [{ y, ...number, format: '', place: 'slab' as const, times: 1 }];
  });
  const links = read.filter((one) => one.grader !== null);
  const own = read.filter((one) => item !== null && isSameNumber(item, one));
  const labels = links.length > 0 ? links : own;
  return labels.some(({ y }) => y > 1 - LABEL) && !labels.some(({ y }) => y < LABEL);
}

/**
 * Reads the whole photo, when we do not know where the slab is. Other slabs can be in it, so this can
 * confirm a number, but never say that it is another one.
 */
export async function readPhoto(item: Item, photo: Raster): Promise<FoundNumber[]> {
  const numbers: FoundNumber[] = [];
  add(numbers, await readCodes(photo), () => 'photo');
  if (!isClear(item, numbers)) {
    add(numbers, await readCodes(photo, { scale: 1, sharpen: 1.5 }), () => 'photo');
  }
  return trustOwn(item, numbers);
}

/** The seller has read this number too. So it stays certain when they change the number of the item. */
function trustOwn(item: Item, numbers: FoundNumber[]): FoundNumber[] {
  return numbers.map((one) =>
    item !== null && isSameNumber(item, one) ? { ...one, times: Math.max(one.times, 2) } : one,
  );
}

/** Keeps the slab numbers of one more reading. Other texts can be private, so they end here. */
function add(
  numbers: FoundNumber[],
  codes: readonly Code[],
  placeOf: (code: Code) => FoundNumber['place'],
): void {
  const inThisReading = new Set<FoundNumber>();
  for (const code of codes) {
    const read = readSlabNumber(code.text);
    if (read === undefined) continue;
    const { format } = code;
    const place = placeOf(code);
    let one = numbers.find(
      (known) =>
        known.number === read.number &&
        known.grader === read.grader &&
        known.format === format &&
        known.place === place,
    );
    if (one === undefined) {
      one = { ...read, format, place, times: 0 };
      numbers.push(one);
    }
    if (!inThisReading.has(one)) one.times += 1; // two labels with one number are one reading
    inThisReading.add(one);
  }
}
