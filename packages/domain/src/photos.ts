export const PHOTO_KINDS = ['front', 'back', 'other'] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];

export const PHOTO_STATES = ['waiting', 'processing', 'ready', 'rejected'] as const;
export type PhotoState = (typeof PHOTO_STATES)[number];

/** Clockwise from the top left, in pixels of the upright original. */
export type Corners = [Point, Point, Point, Point];
type Point = [x: number, y: number];

/** docs/SLAB_CAPTURE.md, section 3, step 7. */
export interface StudioSettings {
  /** 0 = none, 1 = as in the specification. */
  shadowIntensity: number;
  softenGlare: boolean;
  bevelHighlight: boolean;
}

export const DEFAULT_STUDIO_SETTINGS: StudioSettings = {
  shadowIntensity: 1,
  softenGlare: true,
  bevelHighlight: true,
};

export interface PhotoChecks {
  /** How the slab was found. null = this is not a photo of a slab. */
  corners: 'set' | 'found' | 'not_found' | null;
}

/** Where a new upload goes. Nobody but our worker ever reads it: nothing in it has been checked. */
export const uploadKey = (photoId: string) => `incoming/${photoId}`;

/** The files of a photo. */
export const photoKeys = (photoId: string, rendering: number) => ({
  folder: `photos/${photoId}`,
  /** As it was uploaded, without the metadata. */
  original: `photos/${photoId}/original`,
  large: `photos/${photoId}/${rendering}-large.webp`,
  thumbnail: `photos/${photoId}/${rendering}-thumbnail.webp`,
});
