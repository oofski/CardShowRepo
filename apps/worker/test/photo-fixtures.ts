// Photo files full of private data. Every planted text starts with SECRET, so one search proves whether any is left.
import sharp, { type Sharp } from 'sharp';

export const jpegBlock = (marker: number, body: Uint8Array | string) => {
  const data = typeof body === 'string' ? Buffer.from(body, 'latin1') : body;
  return Buffer.concat([
    Buffer.from([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff]),
    data,
  ]);
};
export const webpBlock = (name: string, body: Uint8Array | string) => {
  const data = typeof body === 'string' ? Buffer.from(body, 'latin1') : body;
  const head = Buffer.from(`${name}\0\0\0\0`, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length & 1)]);
};

/** EXIF as a phone writes it: maker, serial number, maker note, GPS position 40.7128 N 74.0060 W, thumbnail. */
export function phoneExif(orientation: number, big = false): Buffer {
  const u16 = (v: number) => {
    const b = Buffer.alloc(2);
    if (big) b.writeUInt16BE(v);
    else b.writeUInt16LE(v);
    return b;
  };
  const u32 = (v: number) => {
    const b = Buffer.alloc(4);
    if (big) b.writeUInt32BE(v);
    else b.writeUInt32LE(v);
    return b;
  };
  const text = (s: string) => Buffer.from(`${s}\0`, 'latin1');
  const rationals = (...v: [number, number][]) =>
    Buffer.concat(v.flatMap(([a, b]) => [u32(a), u32(b)]));
  type Entry = [tag: number, type: number, count: number, value: Buffer | (() => number)];
  const directories: { entries: Entry[]; next?: number }[] = [
    {
      entries: [
        [0x010f, 2, 13, text('SECRET-MAKER')],
        [0x0110, 2, 13, text('SECRET-MODEL')],
        [0x0112, 3, 1, Buffer.concat([u16(orientation), u16(0)])],
        [0x8769, 4, 1, () => offsets[1] ?? 0],
        [0x8825, 4, 1, () => offsets[2] ?? 0],
      ],
      next: 3,
    },
    {
      entries: [
        [0x927c, 7, 200, Buffer.from('SECRET-MAKERNOTE'.padEnd(200, '\x07'), 'latin1')],
        [0xa430, 2, 13, text('SECRET-OWNER')],
        [0xa431, 2, 14, text('SECRET-SERIAL')],
      ],
    },
    {
      entries: [
        [1, 2, 2, Buffer.concat([text('N'), u16(0)])],
        [2, 5, 3, rationals([40, 1], [42, 1], [4608, 100])],
        [3, 2, 2, Buffer.concat([text('W'), u16(0)])],
        [4, 5, 3, rationals([74, 1], [0, 1], [2160, 100])],
        [0x1d, 2, 11, text('2026:12:25')],
      ],
    },
    {
      entries: [
        [0x0201, 4, 1, () => thumbnailAt],
        [0x0202, 4, 1, u32(18)],
      ],
    },
  ];
  const offsets: number[] = [];
  let thumbnailAt = 0;
  // Twice: the first round finds the offsets, the second writes them.
  let out = Buffer.alloc(0);
  for (let round = 0; round < 2; round++) {
    out = Buffer.concat([Buffer.from(big ? 'MM\0*' : 'II*\0', 'latin1'), u32(8)]);
    directories.forEach(({ entries, next }, i) => {
      offsets[i] = out.length;
      let extra = out.length + 2 + entries.length * 12 + 4;
      const values: Buffer[] = [];
      const rows = entries.map(([tag, type, count, raw]) => {
        const value = typeof raw === 'function' ? u32(raw()) : raw;
        if (value.length <= 4) return Buffer.concat([u16(tag), u16(type), u32(count), value]);
        const row = Buffer.concat([u16(tag), u16(type), u32(count), u32(extra)]);
        values.push(value, Buffer.alloc(value.length & 1));
        extra += value.length + (value.length & 1);
        return row;
      });
      out = Buffer.concat([
        out,
        u16(entries.length),
        ...rows,
        u32(next === undefined ? 0 : (offsets[next] ?? 0)),
        ...values,
      ]);
    });
    thumbnailAt = out.length;
  }
  return Buffer.concat([out, Buffer.from('\xff\xd8SECRET-THUMB\xff\xda\xff\xd9', 'latin1')]);
}

const xmp =
  'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="SECRET-XMP"/></rdf:RDF></x:xmpmeta>';
const iptc = 'Photoshop 3.0\x008BIM\x04\x04\0\0\0\0\0\x10\x1c\x02\x50\0\x0bSECRET-IPTC';
const video = Buffer.concat([
  Buffer.from('\0\0\0\x18ftypmp42\0\0\0\0isommp42', 'latin1'),
  Buffer.from('SECRET-VIDEO'.repeat(500), 'latin1'),
]);

/** Fine detail and strong colour, so a changed pixel cannot hide. */
export async function pixels(
  width: number,
  height: number,
  channels: 1 | 3 | 4 = 3,
): Promise<Sharp> {
  const data = Uint8Array.from({ length: width * height * channels }, (_, i) => {
    const p = Math.floor(i / channels),
      x = p % width,
      y = Math.floor(p / width);
    return (
      128 +
      90 * Math.sin((x * (1 + (i % channels))) / 9) +
      30 * Math.cos(y / 5) +
      ((x * 7 + y * 13 + i) % 11)
    );
  });
  return sharp(data, { raw: { width, height, channels } });
}

export async function jpegFixtures(
  orientation = 6,
): Promise<Record<string, { clean: Buffer; full: Buffer }>> {
  const picture = await pixels(320, 200);
  const variants: Record<string, Buffer> = {
    baseline: await picture.clone().jpeg({ quality: 90 }).toBuffer(),
    'progressive 4:4:4': await picture
      .clone()
      .jpeg({ quality: 90, progressive: true, chromaSubsampling: '4:4:4' })
      .toBuffer(),
    mozjpeg: await picture.clone().jpeg({ quality: 85, mozjpeg: true }).toBuffer(),
    'Display P3': await picture.clone().withIccProfile('p3').jpeg({ quality: 90 }).toBuffer(),
    grey: await (await pixels(320, 200, 1)).toColourspace('b-w').jpeg().toBuffer(),
    'CMYK with a large profile': await picture
      .clone()
      .toColourspace('cmyk')
      .withIccProfile('cmyk')
      .jpeg()
      .toBuffer(),
  };
  return Object.fromEntries(
    Object.entries(variants).map(([name, clean]) => {
      const head = clean.subarray(0, 2);
      const full = Buffer.concat([
        head,
        jpegBlock(
          0xe1,
          Buffer.concat([
            Buffer.from('Exif\0\0', 'latin1'),
            phoneExif(orientation, name === 'mozjpeg'),
          ]),
        ),
        jpegBlock(0xe1, xmp),
        jpegBlock(0xed, iptc),
        jpegBlock(0xfe, 'SECRET-COMMENT'),
        jpegBlock(0xe0, 'JFXX\0\x10SECRET-JFXX'),
        jpegBlock(0xe2, 'MPF\0II*\0SECRET-MPF'),
        jpegBlock(0xeb, 'JP\0\0SECRET-C2PA'),
        jpegBlock(0xef, 'SECRET-APP15'),
        clean.subarray(2),
        video,
      ]);
      return [name, { clean, full }];
    }),
  );
}

export async function webpFixtures(
  orientation = 6,
): Promise<Record<string, { clean: Buffer; full: Buffer }>> {
  const picture = await pixels(320, 200);
  const variants: Record<string, Buffer> = {
    lossy: await picture.clone().webp({ quality: 88 }).toBuffer(),
    lossless: await picture.clone().webp({ lossless: true }).toBuffer(),
    'with alpha': await (await pixels(320, 200, 4)).webp({ quality: 88 }).toBuffer(),
    'Display P3': await picture.clone().withIccProfile('p3').webp({ quality: 88 }).toBuffer(),
  };
  return Object.fromEntries(
    Object.entries(variants).map(([name, clean]) => {
      const extended = clean.toString('latin1', 12, 16) === 'VP8X';
      const head = Buffer.alloc(10);
      if (extended) clean.copy(head, 0, 20, 30);
      else {
        head.writeUIntLE(319, 4, 3);
        head.writeUIntLE(199, 7, 3);
      }
      head[0] = (head[0] ?? 0) | 0x08 | 0x04;
      const body = Buffer.concat([
        Buffer.from('WEBP'),
        webpBlock('VP8X', head),
        clean.subarray(extended ? 30 : 12),
        webpBlock('EXIF', phoneExif(orientation)),
        webpBlock('XMP ', xmp),
        webpBlock('ZZZZ', 'SECRET-UNKNOWN'),
      ]);
      const size = Buffer.alloc(4);
      size.writeUInt32LE(body.length);
      return [name, { clean, full: Buffer.concat([Buffer.from('RIFF'), size, body, video]) }];
    }),
  );
}
