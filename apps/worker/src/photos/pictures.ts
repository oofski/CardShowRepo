import type { Corners, PhotoChecks, StudioSettings } from '@app/domain';

import { decodePhoto, fromPixels, type Pixels } from './decode.ts';

export interface PictureRequest {
  file: Buffer;
  /** null for everything that is not the front or back of a slab. */
  slab: { corners: Corners | null; settings: StudioSettings } | null;
}

export interface Pictures {
  large: Buffer;
  thumbnail: Buffer;
  /** What we keep of the upload, to make the pictures again. */
  original: { file: Buffer; type: string } | null;
  checks: PhotoChecks;
}

const LARGE_SIDE = 1_600;
const THUMBNAIL_SIDE = 400;

/** Makes the pictures that people see. It runs in a process of its own: see run.ts. */
export async function makePictures({ file }: PictureRequest): Promise<Pictures> {
  const pixels = await decodePhoto(file, LARGE_SIDE);
  return { ...(await plainPictures(pixels)), original: null, checks: { corners: null } };
}

/** The whole photo, as it is. */
async function plainPictures(pixels: Pixels): Promise<Pick<Pictures, 'large' | 'thumbnail'>> {
  const large = await fromPixels(pixels).webp({ quality: 85 }).toBuffer();
  const thumbnail = await fromPixels(pixels)
    .resize({
      width: THUMBNAIL_SIDE,
      height: THUMBNAIL_SIDE,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: 80 })
    .toBuffer();
  return { large, thumbnail };
}
