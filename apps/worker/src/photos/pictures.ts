import type {
  Corners,
  Cut,
  FoundNumber,
  PhotoChecks,
  PhotoWarning,
  Point,
  SlabNumber,
  StudioSettings,
} from '@app/domain';
import {
  areUsable,
  cardSizes,
  cardWidth,
  findCut,
  SMALL_CARD,
  measure,
  present,
  type Raster,
  scaleCorners,
  type Shape,
  shapeOf,
  SLAB,
  straighten,
  warningsFor,
} from '@app/slab';

import { BadPhotoError, decodePhoto, type DecodedPhoto, sizeOf } from './decode.ts';
import { encode, MOST_BYTES, WHITE_BYTES } from './encode.ts';
import { barePhotoFile } from './photo-file.ts';
import { readPhoto, readPlate } from './slab/check-plate.ts';
import { findSlab } from './slab/find-slab.ts';

export interface PictureRequest {
  file: Buffer;
  /** null for everything that is not the front or back of a card: a sealed box, or another photo. */
  slab: {
    /** 'card': it has no case, and no number to read. */
    shape: Shape;
    /** null when the seller has not given the number yet. */
    number: SlabNumber | null;
    /** In pixels of the upright file. null = look for them. */
    corners: { state: 'set' | 'found'; corners: Corners } | null;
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

/**
 * The pictures come first, because reading the numbers can fail. After the numbers they come again when the
 * slab was upside down.
 */
export type Result = { pictures: Pictures } | { numbers: FoundNumber[] };

const LARGE_SIDE = 1_600;
const ORIGINAL_SIDE = 2_400;
const THUMBNAIL = { width: 400, height: 550 };
/**
 * The small one of a studio picture. A list shows only the card on it (D82), up to 244 points wide, and a good screen has two
 * pixels for each. With so many pixels a low quality looks better than fewer good ones, and takes the same bytes.
 */
const STUDIO_THUMBNAIL = { size: { width: 600, height: 917 }, quality: 36, lowest: 28 };
/** For one that is so grainy that it does not fit. */
const GRAINY_THUMBNAIL = { size: { width: 360, height: 550 }, quality: 80 };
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
  const located = await locate(photo, slab.corners, slab.shape);
  if (located.state === 'unsure' || located.state === 'not_found') {
    const { state: cornerState, corners: foundCorners } = located;
    const checks = { cornerState, foundCorners, warnings: [], measured: null, cut: null };
    give({ pictures: { ...(await plainPictures(photo)), original, corners: null, checks } });
    give({ numbers: slab.shape === 'card' ? [] : await readPhoto(slab.number, photo) });
    return;
  }
  const { state, corners } = located;
  // Somebody can have put the corners of a graded one on the card alone. It must not be stretched into a slab.
  if (slab.shape === 'card' || (state === 'set' && shapeOf(corners, photo) === 'card')) {
    const plate = straighten(photo, corners, 'card');
    const { large, thumbnail, quality, cut } = await studioPictures(plate, slab.settings, 'card');
    const warnings: PhotoWarning[] = [];
    if (cardWidth(corners) < SMALL_CARD) warnings.push('too_small');
    if (quality < GOOD_QUALITY) warnings.push('grainy');
    const checks = { cornerState: state, foundCorners: corners, warnings, measured: null, cut };
    const set = state === 'set' ? corners : null;
    give({ pictures: { large, thumbnail, original, corners: set, checks } });
    // On a slab that lies on its side there is still a number to compare.
    give({ numbers: slab.shape === 'card' ? [] : await readPhoto(slab.number, photo) });
    return;
  }

  const render = async (plate: Raster, at: Corners) => {
    const measured = measure(plate, at);
    const { large, thumbnail, quality, cut } = await studioPictures(plate, slab.settings);
    const warnings = warningsFor(measured);
    if (quality < GOOD_QUALITY) warnings.push('grainy');
    const checks = { cornerState: state, foundCorners: at, warnings, measured, cut };
    const set = state === 'set' ? at : null;
    give({ pictures: { large, thumbnail, original, corners: set, checks } });
  };
  const plate = straighten(photo, corners, 'slab');
  await render(plate, corners);
  const { numbers, isUpsideDown } = await readPlate(slab.number, plate, state === 'set');
  give({ numbers });
  if (isUpsideDown) {
    const [a, b, c, d] = corners;
    const upright: Corners = [c, d, a, b];
    await render(straighten(photo, upright, 'slab'), upright);
  }
}

/** For the picture of a card on white, from the original that we have kept. */
export interface WhiteRequest {
  file: Buffer;
  white: {
    shape: Shape;
    /** In pixels of the file. */
    corners: Corners;
  };
}

/** Other stores want a JPEG on white. Nothing else in it is new: it is the studio picture that buyers see here. */
export async function drawWhite({ file, white }: WhiteRequest): Promise<Buffer> {
  const { shape, corners } = white;
  const plate = straighten(await decodePhoto(file, ORIGINAL_SIDE), corners, shape);
  const settings = { backdrop: 'white', shadowIntensity: 1, bevelHighlight: true } as const;
  const picture = present(plate, settings, shape);
  return (await encode(picture, { quality: 88, mostBytes: WHITE_BYTES, type: 'jpeg' })).file;
}

/** For a studio picture from before D82, of which nobody has written down where the card is on it. */
export interface CutRequest {
  /** The large one, as people see it. */
  file: Buffer;
  look: {
    /** null = a slab, which always has the same place. */
    card: { original: Buffer; corners: Corners } | null;
  };
}
export interface FoundCut {
  cut: Cut;
  /** The small picture again, as the new ones are. */
  thumbnail: Buffer;
}

/** null when it is not certain. Nothing on the picture changes. */
export async function lookForCut({ file, look }: CutRequest): Promise<FoundCut | null> {
  const picture = await decodePhoto(file);
  const { card } = look;
  const cut =
    card === null
      ? findCut(picture, [SLAB], 'slab')
      : findCut(picture, cardSizes(card.corners, await sizeOf(card.original)), 'card');
  return cut && { cut, thumbnail: await smallStudioPicture(picture) };
}

type Located =
  | { state: 'set'; corners: Corners }
  | { state: 'found'; corners: Corners }
  | { state: 'unsure'; corners: Corners | null }
  | { state: 'not_found'; corners: null };

async function locate(
  photo: DecodedPhoto,
  known: NonNullable<PictureRequest['slab']>['corners'],
  shape: Shape,
): Promise<Located> {
  if (known !== null) {
    const corners = scaleCorners(known.corners, photo.uploaded, photo);
    // The photo can come before anybody has said that the card is graded, and a slab can lie on its side.
    return areUsable(corners, photo, shape) || areUsable(corners, photo, 'card')
      ? { state: known.state, corners }
      : { state: 'unsure', corners: null };
  }
  const found = await findSlab(photo, shape);
  if (found === undefined) return { state: 'not_found', corners: null };
  if (found.isSure) return { state: 'found', corners: found.corners };
  // A slab that is cut off has corners outside the photo, where nobody can drag them from.
  const inside = ([x, y]: Point): Point => [clamp(x, photo.width), clamp(y, photo.height)];
  const [a, b, c, d] = found.corners;
  return { state: 'unsure', corners: [inside(a), inside(b), inside(c), inside(d)] };
}

const clamp = (value: number, most: number) => Math.max(0, Math.min(most, value));

async function studioPictures(plate: Raster, settings: StudioSettings, shape: Shape = 'slab') {
  const picture = present(plate, settings, shape);
  const [large, thumbnail] = await Promise.all([
    encode(picture, { quality: 86, mostBytes: MOST_BYTES.large }),
    smallStudioPicture(picture),
  ]);
  return { large: large.file, thumbnail, quality: large.quality, cut: picture.cut };
}

async function smallStudioPicture(picture: Raster): Promise<Buffer> {
  const mostBytes = MOST_BYTES.thumbnail;
  try {
    return (await encode(picture, { ...STUDIO_THUMBNAIL, mostBytes })).file;
  } catch (error) {
    if (!(error instanceof BadPhotoError)) throw error;
    return (await encode(picture, { ...GRAINY_THUMBNAIL, mostBytes })).file;
  }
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
