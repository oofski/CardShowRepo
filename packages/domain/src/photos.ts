import type { FoundNumber } from './slab-numbers.ts';

export const PHOTO_KINDS = ['front', 'back', 'other'] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];

export const PHOTO_STATES = ['waiting', 'processing', 'ready', 'rejected'] as const;
export type PhotoState = (typeof PHOTO_STATES)[number];

/** Clockwise from the top left, in pixels of the upright photo. */
export type Corners = readonly [Point, Point, Point, Point];
export type Point = readonly [x: number, y: number];

export const BACKDROPS = ['catalog', 'white'] as const;
/** docs/SLAB_CAPTURE.md, section 3, step 5. */
export interface StudioSettings {
  /** catalog = a soft grey studio. white = what most marketplaces ask for. */
  backdrop: (typeof BACKDROPS)[number];
  /** 0 = none, 1 = as in the specification. */
  shadowIntensity: number;
  /** A bright line along the edge of the plastic. */
  bevelHighlight: boolean;
}
export const DEFAULT_STUDIO_SETTINGS: StudioSettings = {
  backdrop: 'catalog',
  shadowIntensity: 1,
  bevelHighlight: true,
};

export const CORNER_STATES = ['set', 'found', 'unsure', 'not_found'] as const;
export const PHOTO_WARNINGS = ['too_small', 'blurred', 'no_label', 'glare', 'grainy'] as const;
export type PhotoWarning = (typeof PHOTO_WARNINGS)[number];

/** What stands on a studio picture. */
export const CUT_SHAPES = ['slab', 'card'] as const;
/**
 * Where the slab or the card is on its studio picture, so that a page can show it without the ground around it (D82). The
 * place is in shares of the picture, and so the same for each size of it.
 */
export interface Cut {
  /** card: it has no case, or a sleeve or a toploader. */
  shape: (typeof CUT_SHAPES)[number];
  left: number;
  top: number;
  width: number;
  height: number;
  /** Its width divided by its height, as people see it. */
  aspect: number;
  /** The radius of its corners, as a share of its width. */
  radius: number;
}

/** What the worker has noticed in the photo of a slab. */
export interface PhotoChecks {
  /** There is a studio picture only when the corners are set or found. Otherwise a person has to look. */
  cornerState: (typeof CORNER_STATES)[number];
  /** When we are unsure, a first guess to start from. */
  foundCorners: Corners | null;
  /** The person should take the photo again, but may keep it. */
  warnings: PhotoWarning[];
  /** For finding better limits, once there are real photos. Of the straightened slab. */
  measured: { width: number; blur: number | null; labelGlare: number; cardGlare: number } | null;
  /** Compare them with the item when they are shown, because its number can change. */
  numbers: FoundNumber[];
  /**
   * null = nobody knows it for sure, and the whole picture shows. Missing in what was written before D82, until the job
   * photos.cut has looked at the picture.
   */
  cut?: Cut | null;
}

/**
 * The corners that a studio picture is made with. null = we do not know them. Only a person who asks for it starts a new
 * search: another backdrop must not lose the slab.
 */
export function knownCorners({
  corners,
  checks,
}: {
  corners: Corners | null;
  checks: PhotoChecks | null;
}): { state: 'set' | 'found'; corners: Corners } | null {
  if (corners !== null) return { state: 'set', corners };
  return checks?.cornerState === 'found' && checks.foundCorners !== null
    ? { state: 'found', corners: checks.foundCorners }
    : null;
}

/** The folder of the test world, in which it has all of these again (D73). The backup leaves it out (backup/backup.sh). */
export const TEST_FOLDER = 'testing';

/** Where a new upload goes. Nobody but our worker ever reads it: nothing in it has been checked. */
export const uploadKey = (photoId: string) => `incoming/${photoId}`;

/** The files of a photo. */
export const photoKeys = (photoId: string, rendering: number) => ({
  folder: `photos/${photoId}`,
  /** The upload without its metadata. It shows everything around the slab, so only the seller sees it. */
  original: `photos/${photoId}/original`,
  large: `photos/${photoId}/${rendering}-large.webp`,
  thumbnail: `photos/${photoId}/${rendering}-thumbnail.webp`,
});

/** The same picture on white, for other stores. It goes after some hours, and nothing in the tables tells of it. */
export const whiteKey = (photoId: string, rendering: number) => `white/${photoId}-${rendering}.jpg`;
