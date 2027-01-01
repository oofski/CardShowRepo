/**
 * Pictures of cards as our worker makes them (D19, D82): on the stage, with what it writes down about them. The same code
 * makes them here. `addItem(seller, { picture: await studioPicture('card') })`.
 */
import { type Cut, DEFAULT_STUDIO_SETTINGS } from '@app/domain';
import { compose, findCut, type Shape, type Size } from '@app/slab';
import sharp from 'sharp';

import { oldStage } from '../../apps/worker/test/slab/old-stage.ts';

/** The two files of a photo. */
export interface TestPicture {
  large: Buffer;
  thumbnail: Buffer;
  /** Where the card is. null = a whole photo, because nobody was sure. Missing: a photo that no worker has looked at. */
  cut?: Cut | null;
}

/** The colour of the card at its edge, which nothing else in the app has. It is the plastic of the slab too. */
export const EDGE = [0x0c, 0x8a, 0x5c] as const;

const PLATES = {
  slab: { shape: 'slab', width: 1_200, height: 1_980 },
  card: { shape: 'card', width: 1_200, height: 1_680 },
  wide: { shape: 'card', width: 1_300, height: 929 },
  narrow: { shape: 'card', width: 1_043, height: 1_900 },
} as const;

/** The straight thing itself: a slab with a label, or a card with a border. Edge and corners have the same colour. */
const drawPlate = ({ shape, width, height }: Size & { shape: Shape }) => {
  const top = shape === 'slab' ? 440 : 60;
  const label = `<rect x="90" y="80" width="${width - 180}" height="280" fill="#fff" stroke="#b91c1c" stroke-width="20"/>
    <path d="M150 170h380M150 230h300M150 290h340" stroke="#14213d" stroke-width="22"/>`;
  const [middle, down] = [width / 2, height - top - 60];
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="${width}" height="${height}" fill="rgb(${EDGE.join(' ')})"/>
    ${shape === 'slab' ? label : ''}
    <rect x="90" y="${top + 30}" width="${width - 180}" height="${down - 30}" fill="#1d4ed8"/>
    <circle cx="${middle}" cy="${top + down * 0.35}" r="${down * 0.13}" fill="#ffe8d6"/>
    <path d="M${middle - down * 0.24} ${height - 60}c0-${down * 0.4} ${down * 0.48}-${down * 0.4} ${down * 0.48} 0z" fill="#ffd166"/>
  </svg>`);
};

const known = new Map<keyof typeof PLATES, Promise<TestPicture>>();
/** A slab, a card without a case, one that lies on its side, or an old narrow one. */
export function studioPicture(what: keyof typeof PLATES = 'slab'): Promise<TestPicture> {
  const made =
    known.get(what) ??
    (async () => {
      const plate = PLATES[what];
      const { width, height, shape } = plate;
      const data = await sharp(drawPlate(plate)).removeAlpha().raw().toBuffer();
      const { cut, ...picture } = compose(
        { data, width, height, channels: 3 },
        DEFAULT_STUDIO_SETTINGS,
        shape,
      );
      const { data: pixels, ...raw } = picture;
      const all = sharp(pixels, { raw });
      const [large, thumbnail] = await Promise.all([
        all.clone().webp({ quality: 86 }).toBuffer(),
        all.clone().resize(600, 917).webp({ quality: 60 }).toBuffer(),
      ]);
      return { large, thumbnail, cut };
    })();
  known.set(what, made);
  return made;
}

/** One from before D56, as the job of D82 finds it: its ground gets darker towards the edges of the file. */
export async function oldPicture(): Promise<TestPicture> {
  const size = { width: 1_120, height: 1_568 };
  const plate = await sharp(drawPlate({ shape: 'card', ...size }))
    .removeAlpha()
    .raw()
    .toBuffer();
  const picture = await oldStage({ data: plate, ...size, channels: 3 }, 'card', 7);
  const { data, ...raw } = picture;
  const all = sharp(data, { raw });
  const [large, thumbnail] = await Promise.all([
    all.clone().webp({ quality: 86 }).toBuffer(),
    all.clone().resize(600, 917).webp({ quality: 60 }).toBuffer(),
  ]);
  const cut = findCut(picture, [size], 'card');
  if (cut === null) throw new Error('The card is not found on the stage of before');
  return { large, thumbnail, cut };
}

/** A photo as somebody took it, with everything around the card: a table, and in it something green. */
export async function wholePhoto(width = 1_200, height = 1_600): Promise<TestPicture> {
  const drawn =
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="${width}" height="${height}" fill="#8a6a4a"/>
    <rect x="${width * 0.25}" y="${height * 0.2}" width="${width * 0.5}" height="${height * 0.6}" fill="rgb(${EDGE.join(' ')})"/>
  </svg>`);
  const size = (most: number) =>
    sharp(drawn).resize(most, most, { fit: 'inside' }).webp().toBuffer();
  const [large, thumbnail] = await Promise.all([size(1_600), size(550)]);
  return { large, thumbnail, cut: null };
}
