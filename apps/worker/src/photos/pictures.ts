import type { Corners, FoundNumber, PhotoChecks, SlabNumber, StudioSettings } from '@app/domain';

import { decodePhoto, type DecodedPhoto } from './decode.ts';
import { encode, MOST_BYTES } from './encode.ts';
import { barePhotoFile } from './photo-file.ts';
import { readPhoto, readPlate } from './slab/check-plate.ts';
import { areUsable, findSlab, scaleCorners } from './slab/find-slab.ts';
import type { Raster } from './slab/geometry.ts';
import { measure, warningsFor } from './slab/measure.ts';
import { compose, plateSize } from './slab/studio.ts';
import { warp } from './slab/warp.ts';

export interface PictureRequest {
  file: Buffer;
  /** null for everything that is not the front or back of a slab. */
  slab: {
    /** null when the seller has not given the number yet. */
    number: SlabNumber | null;
    /** As someone has set them, in pixels of the upright file. null = look for them. */
    corners: Corners | null;
    settings: StudioSettings;
  } | null;
}

export interface Pictures {
  large: Buffer;
  thumbnail: Buffer;
  /** What we keep of the photo of a slab, to make the pictures again. */
  original: { file: Buffer; type: string } | null;
  /** The corners that someone has set, now in pixels of the original that we keep. */
  corners: Corners | null;
  checks: Omit<PhotoChecks, 'numbers'> | null;
}

/** The pictures come first, and again when the slab was upside down. Reading the numbers can fail. */
export type Result = { pictures: Pictures } | { numbers: FoundNumber[] };

const LARGE_SIDE = 1_600;
const ORIGINAL_SIDE = 2_400;
const THUMBNAIL = { width: 400, height: 550 };
/** Below this the grain of a photo has cost detail. */
const GOOD_QUALITY = 74;

/** Makes the pictures that people see. It runs in a process of its own: see run.ts. */
export async function makePictures(
  { file, slab }: PictureRequest,
  give: (result: Result) => void,
): Promise<void> {
  if (slab === null) {
    const pictures = await plainPictures(await decodePhoto(file, LARGE_SIDE));
    give({ pictures: { ...pictures, original: null, corners: null, checks: null } });
    return;
  }
  const photo = await decodePhoto(file, ORIGINAL_SIDE);
  const original = await keepOriginal(file, photo);
  const located = await locate(photo, slab.corners);
  if (located.state === 'unsure' || located.state === 'not_found') {
    const { state: cornerState, corners: foundCorners } = located;
    const checks = { cornerState, foundCorners, warnings: [], measured: null };
    give({ pictures: { ...(await plainPictures(photo)), original, corners: null, checks } });
    give({ numbers: await readPhoto(slab.number, photo) });
    return;
  }
  const { state, corners } = located;

  const render = async (plate: Raster, at: Corners) => {
    const measured = measure(plate, at);
    const { large, thumbnail, quality } = await studioPictures(plate, slab.settings);
    const warnings = warningsFor(measured);
    if (quality < GOOD_QUALITY) warnings.push('grainy');
    const checks = { cornerState: state, foundCorners: at, warnings, measured };
    const set = state === 'set' ? at : null;
    give({ pictures: { large, thumbnail, original, corners: set, checks } });
  };
  const straighten = (at: Corners) => warp(photo, at, plateSize.width, plateSize.height);
  const plate = straighten(corners);
  await render(plate, corners);
  const { numbers, isUpsideDown } = await readPlate(slab.number, plate);
  if (isUpsideDown) {
    const [a, b, c, d] = corners;
    const upright: Corners = [c, d, a, b];
    await render(straighten(upright), upright);
  }
  give({ numbers });
}

type Located =
  | { state: 'set'; corners: Corners }
  | { state: 'found'; corners: Corners }
  | { state: 'unsure'; corners: Corners | null }
  | { state: 'not_found'; corners: null };

async function locate(photo: DecodedPhoto, sent: Corners | null): Promise<Located> {
  if (sent !== null) {
    const corners = scaleCorners(sent, photo.uploaded, photo);
    return areUsable(corners, photo)
      ? { state: 'set', corners }
      : { state: 'unsure', corners: null };
  }
  const found = await findSlab(photo);
  if (found === undefined) return { state: 'not_found', corners: null };
  const { isSure, corners } = found;
  return isSure ? { state: 'found', corners } : { state: 'unsure', corners };
}

async function studioPictures(plate: Raster, settings: StudioSettings) {
  const picture = await compose(plate, settings);
  const [large, thumbnail] = await Promise.all([
    encode(picture, { quality: 86, mostBytes: MOST_BYTES.large }),
    encode(picture, {
      quality: 80,
      mostBytes: MOST_BYTES.thumbnail,
      size: { width: 360, height: 550 },
    }),
  ]);
  return { large: large.file, thumbnail: thumbnail.file, quality: large.quality };
}

/** The whole photo, as it is. */
async function plainPictures(photo: Raster): Promise<Pick<Pictures, 'large' | 'thumbnail'>> {
  const size = { width: LARGE_SIDE, height: LARGE_SIDE };
  const [large, thumbnail] = await Promise.all([
    encode(photo, { quality: 85, mostBytes: MOST_BYTES.large, size }),
    encode(photo, { quality: 80, mostBytes: MOST_BYTES.thumbnail, size: THUMBNAIL }),
  ]);
  return { large: large.file, thumbnail: thumbnail.file };
}

/**
 * A photo as the app should send it keeps its compressed picture untouched, and only loses its metadata.
 * A larger one, or a PNG, is encoded again.
 */
async function keepOriginal(
  file: Buffer,
  photo: DecodedPhoto,
): Promise<{ file: Buffer; type: string }> {
  const { width, height } = photo.uploaded;
  const isPng = file[0] === 0x89;
  if (!isPng && Math.max(width, height) <= ORIGINAL_SIDE) {
    const bare = barePhotoFile(file);
    if (bare.file.length <= MOST_BYTES.original) return bare;
  }
  const again = await encode(photo, { quality: 85, mostBytes: MOST_BYTES.original, effort: 2 });
  return { file: again.file, type: 'image/webp' };
}
