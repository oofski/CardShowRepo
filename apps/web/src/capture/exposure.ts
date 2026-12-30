/** How much light there was for a photo, as the camera wrote it into the file. Each part can be missing. */
export interface Exposure {
  /** For how long it took in light. */
  seconds?: number;
  iso?: number;
  aperture?: number;
}

/** It stands at the start of a JPEG, in a block of 64 kB at most. Another block of that size can come before it. */
const HEAD = 160 * 1_024;
const NUMBERS = new Map<number, keyof Exposure>([
  [0x82_9a, 'seconds'],
  [0x82_9d, 'aperture'],
  [0x88_27, 'iso'],
]);
/** Where the numbers of the camera are, in the first list of the block. */
const MORE = 0x87_69;

/**
 * Reads only these three numbers, and nothing about the place or the phone. The file can say anything: what is wrong or
 * cut off counts as missing, and undefined is nothing at all.
 */
export async function readExposure(file: Blob): Promise<Exposure | undefined> {
  try {
    const block = findBlock(new DataView(await file.slice(0, HEAD).arrayBuffer()));
    if (block === undefined) return undefined;
    const first = listAt(block, block.getUint32(4, isLittle(block)));
    const found: Exposure = {};
    for (const [tag, value] of listAt(block, first.get(MORE) ?? 0)) {
      const name = NUMBERS.get(tag);
      if (name !== undefined) found[name] = value;
    }
    return Object.keys(found).length === 0 ? undefined : found;
  } catch {
    return undefined; // it ends before its time
  }
}

/** The block "Exif" of a JPEG, which is a small TIFF of its own. */
function findBlock(view: DataView): DataView | undefined {
  if (view.getUint16(0) !== 0xff_d8) return undefined;
  for (let at = 2; view.getUint8(at) === 0xff && view.getUint8(at + 1) !== 0xda;) {
    const size = view.getUint16(at + 2);
    const isExif = view.getUint8(at + 1) === 0xe1 && view.getUint32(at + 4) === 0x45_78_69_66;
    if (isExif) return new DataView(view.buffer, at + 10, size - 8);
    at += 2 + size;
  }
  return undefined;
}

const isLittle = (block: DataView) => block.getUint16(0) === 0x49_49;

/** The numbers of a list, by their tags. Texts and all else are left out, and so is what no camera can mean. */
function listAt(block: DataView, start: number): Map<number, number> {
  const little = isLittle(block);
  const list = new Map<number, number>();
  if (start === 0) return list;
  const count = block.getUint16(start, little);
  for (let at = start + 2; at < start + 2 + count * 12; at += 12) {
    const value = valueAt(block, at, little);
    if (value !== undefined) list.set(block.getUint16(at, little), value);
  }
  return list;
}

function valueAt(block: DataView, at: number, little: boolean): number | undefined {
  const type = block.getUint16(at + 2, little);
  const first = block.getUint32(at + 8, little);
  let value: number | undefined;
  if (type === 3) value = block.getUint16(at + 8, little);
  if (type === 4) value = first;
  // Two numbers that stand somewhere else.
  if (type === 5 && first + 8 <= block.byteLength) {
    value = block.getUint32(first, little) / block.getUint32(first + 4, little);
  }
  return value !== undefined && value > 0 && Number.isFinite(value) ? value : undefined;
}
