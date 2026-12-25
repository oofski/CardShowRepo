import { BadPhotoError } from './decode.ts';

/**
 * Takes everything out of a JPEG or WebP file that is not the picture: EXIF with the GPS position, XMP, IPTC, comments,
 * thumbnails, maker notes, and whatever a phone appended after the picture (a video, a depth map).
 *
 * The compressed picture is copied byte by byte and never decoded, so its pixels cannot change. This is a list of what
 * may stay, not of what must go: an unknown block is dropped. Two things stay on purpose: the colour profile, and the
 * orientation, written into a new EXIF block that holds nothing else.
 */
export interface BarePhoto {
  type: 'image/jpeg' | 'image/webp';
  file: Buffer<ArrayBuffer>;
}

/** Each scan of a progressive JPEG costs a pass over the whole picture, however small it is. Encoders write 1 to 11. */
const MAX_JPEG_SCANS = 30;
/** Tables, frame and scans together. Bounds the work for a file that is nothing but empty tables. */
const MAX_JPEG_BLOCKS = 1000;
/** A still WebP has at most a handful of blocks. */
const MAX_WEBP_BLOCKS = 100;
/** Real profiles have 0.5 kB to 3 MB. libvips joins at most 100 blocks. */
const MAX_PROFILE_BYTES = 4_000_000;

export function barePhotoFile(input: Uint8Array): BarePhoto {
  const file = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (file[0] === 0xff && file[1] === 0xd8 && file[2] === 0xff) return stripJpeg(file);
  if (latin(file, 0, 4) === 'RIFF' && latin(file, 8, 12) === 'WEBP') return stripWebp(file);
  throw new BadPhotoError('unsupported_type');
}

const damaged = () => new BadPhotoError('damaged');
const latin = (file: Buffer, from: number, to: number) => file.toString('latin1', from, to);

// ---------- JPEG ----------

function stripJpeg(file: Buffer): BarePhoto {
  const picture: Uint8Array[] = []; // tables, frame header and scans, in their order
  const profile: Buffer[] = [];
  let frames = 0;
  let scans = 0;
  let jfif = false;
  let adobe: Buffer | undefined;
  let orientation: number | undefined;
  let at = 2;
  for (;;) {
    if (file[at] !== 0xff) throw damaged();
    while (file[at] === 0xff) at++; // a marker may be padded with FF
    const marker = file[at++];
    if (marker === 0xd9) break; // end of the picture; whatever follows is dropped
    if (marker === undefined || at + 2 > file.length) throw damaged();
    const end = at + file.readUInt16BE(at);
    if (end < at + 2 || end > file.length) throw damaged();
    const body = file.subarray(at + 2, end);
    at = end;
    if (picture.length > MAX_JPEG_BLOCKS) throw damaged();
    switch (marker) {
      case 0xc0: // baseline
      case 0xc1: // extended
      case 0xc2: // progressive
        if (++frames > 1) throw damaged();
        picture.push(segment(marker, body));
        break;
      case 0xc4: // Huffman tables
      case 0xdb: // quantization tables
      case 0xdd: // restart interval
        picture.push(segment(marker, body));
        break;
      case 0xda: {
        if (frames === 0 || ++scans > MAX_JPEG_SCANS) throw damaged();
        at = endOfScan(file, at);
        picture.push(segment(marker, body), file.subarray(end, at));
        break;
      }
      case 0xfe: // comment
        break;
      default:
        if (marker < 0xe0 || marker > 0xef) throw damaged();
        if (scans > 0) break; // decoders have made up their mind by then
        // Decoders read the colour model from these two, so they stay, cut down to the fields they need.
        if (marker === 0xe0 && body.length >= 14 && latin(body, 0, 5) === 'JFIF\0') jfif = true;
        if (marker === 0xee && body.length >= 12 && latin(body, 0, 5) === 'Adobe')
          adobe = body.subarray(0, 12);
        if (marker === 0xe1 && latin(body, 0, 6) === 'Exif\0\0')
          orientation ??= readOrientation(body.subarray(6)); // the first block counts
        if (marker === 0xe2 && body.length > 14 && latin(body, 0, 12) === 'ICC_PROFILE\0')
          profile.push(body.subarray(12));
    }
  }
  if (scans === 0) throw damaged();
  const head: Uint8Array[] = [Buffer.from([0xff, 0xd8])];
  if (jfif) head.push(segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')));
  if (orientation !== undefined && orientation > 1)
    head.push(
      segment(
        0xe1,
        Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), orientationOnly(orientation)]),
      ),
    );
  if (adobe) head.push(segment(0xee, adobe));
  const icc = joinProfile(profile);
  for (let part = 0, count = Math.ceil(icc.length / 65_000); part < count; part++)
    head.push(
      segment(
        0xe2,
        Buffer.concat([
          Buffer.from(`ICC_PROFILE\0${String.fromCharCode(part + 1, count)}`, 'latin1'),
          icc.subarray(part * 65_000, (part + 1) * 65_000),
        ]),
      ),
    );
  return {
    type: 'image/jpeg',
    file: Buffer.concat([...head, ...picture, Buffer.from([0xff, 0xd9])]),
  };
}

function segment(marker: number, body: Uint8Array): Buffer {
  const size = body.length + 2;
  return Buffer.concat([Buffer.from([0xff, marker, size >> 8, size & 0xff]), body]);
}

/** Inside a scan FF is followed by 00 or by a restart marker. Anything else starts the next block. */
function endOfScan(file: Buffer, from: number): number {
  for (let at = from; at + 1 < file.length; at++) {
    if (file[at] !== 0xff) continue;
    const next = file[at + 1] ?? 0;
    if (next === 0 || (next >= 0xd0 && next <= 0xd7)) at++;
    else if (next !== 0xff) return at;
  }
  throw damaged();
}

/**
 * A large profile is split over numbered blocks: part, number of parts, bytes. Some programs write a wrong number of
 * parts or the profile twice. Decoders do not mind and count from 1 up to the first gap, so this does the same.
 */
function joinProfile(blocks: readonly Buffer[]): Buffer {
  const numbered = new Map(blocks.map((block) => [block[0], block.subarray(2)]));
  const parts: Buffer[] = [];
  for (let part = numbered.get(1); part; part = numbered.get(parts.length + 1)) parts.push(part);
  return checkProfile(Buffer.concat(parts));
}

// ---------- WebP ----------

const WEBP = { animation: 0x02, exif: 0x08, alpha: 0x10, profile: 0x20 };
const WEBP_BLOCKS = new Set(['VP8X', 'ICCP', 'ALPH', 'VP8 ', 'VP8L', 'EXIF']);

function stripWebp(file: Buffer): BarePhoto {
  const end = 8 + file.readUInt32LE(4);
  if (end > file.length) throw damaged();
  const found = new Map<string, Buffer>();
  let blocks = 0;
  for (let at = 12; at + 8 <= end;) {
    if (++blocks > MAX_WEBP_BLOCKS) throw damaged();
    const name = latin(file, at, at + 4);
    const next = at + 8 + file.readUInt32LE(at + 4);
    if (next > end) throw damaged();
    if (name === 'ANIM' || name === 'ANMF') throw new BadPhotoError('animated');
    if (WEBP_BLOCKS.has(name) && !found.has(name)) found.set(name, file.subarray(at + 8, next));
    at = next + (next & 1); // blocks start at even positions
  }
  const header = found.get('VP8X');
  const name = found.has('VP8 ') ? 'VP8 ' : 'VP8L';
  const picture = found.get(name);
  if (!picture || (header && header.length !== 10)) throw damaged();
  if (!header) return { type: 'image/webp', file: riff([[name, picture]]) };

  const flags = header[0] ?? 0;
  if (flags & WEBP.animation) throw new BadPhotoError('animated');
  // Decoders look for these blocks only when the header announces them.
  const icc = checkProfile((flags & WEBP.profile && found.get('ICCP')) || Buffer.alloc(0));
  const exif = (flags & WEBP.exif && found.get('EXIF')) || Buffer.alloc(0);
  const orientation = readOrientation(latin(exif, 0, 6) === 'Exif\0\0' ? exif.subarray(6) : exif);
  const alpha = found.get('ALPH');
  const head = Buffer.alloc(10);
  head[0] =
    (icc.length ? WEBP.profile : 0) | (flags & WEBP.alpha) | (orientation > 1 ? WEBP.exif : 0);
  header.copy(head, 4, 4); // width and height
  const kept: [string, Uint8Array][] = [['VP8X', head]];
  if (icc.length) kept.push(['ICCP', icc]);
  if (alpha) kept.push(['ALPH', alpha]);
  kept.push([name, picture]);
  if (orientation > 1) kept.push(['EXIF', orientationOnly(orientation)]);
  return { type: 'image/webp', file: riff(kept) };
}

function riff(blocks: readonly [name: string, body: Uint8Array][]): Buffer<ArrayBuffer> {
  const parts = blocks.flatMap(([name, body]) => {
    const head = Buffer.from(`${name}\0\0\0\0`, 'latin1');
    head.writeUInt32LE(body.length, 4);
    return [head, body, Buffer.alloc(body.length & 1)];
  });
  const file = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP', 'latin1'), ...parts]);
  file.writeUInt32LE(file.length - 8, 4);
  return file;
}

// ---------- both ----------

/** Drops what is not a colour profile, and bytes behind its stated end. */
function checkProfile(icc: Buffer): Buffer {
  const usable =
    icc.length >= 128 && icc.length <= MAX_PROFILE_BYTES && latin(icc, 36, 40) === 'acsp';
  return icc.subarray(0, usable ? Math.max(128, icc.readUInt32BE(0)) : 0);
}

/** Looks up tag 0x0112 in the first directory of an EXIF block. 1 (upright) when there is none. */
function readOrientation(tiff: Buffer): number {
  const order = latin(tiff, 0, 4);
  if (order !== 'II*\0' && order !== 'MM\0*') return 1;
  const little = order === 'II*\0';
  const u16 = (at: number) =>
    at + 2 > tiff.length ? 0 : little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at);
  const u32 = (at: number) =>
    at + 4 > tiff.length ? 0 : little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at);
  const u8 = (at: number) => tiff[at] ?? 0;
  const readers: Record<number, (at: number) => number> = {
    1: u8,
    3: u16,
    4: u32,
    6: u8,
    8: u16,
    9: u32,
  };
  const first = u32(4);
  for (let i = 0, count = u16(first); i < count; i++) {
    const at = first + 2 + i * 12;
    if (at + 12 > tiff.length) break;
    if (u16(at) !== 0x0112) continue;
    // It should be a 16-bit number (3), but some programs write 8 or 32 bits, and decoders read those too. Otherwise
    // such a photo would lie on its side for good.
    const read = readers[u16(at + 2)];
    const value = read && u32(at + 4) > 0 ? read(at + 8) : 1;
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

/** An EXIF block with one entry: the orientation. */
function orientationOnly(orientation: number): Buffer {
  return Buffer.from(
    `II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0${String.fromCharCode(orientation)}\0\0\0\0\0\0\0`,
    'latin1',
  );
}
