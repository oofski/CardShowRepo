import { GLARE, SHARP } from './settings.ts';

/** What one picture of the camera shows. */
export interface Look {
  hasSlab: boolean;
  /** Shares of the label, and only when there is a slab. */
  glare: number;
  sharpness: number;
}

export interface Hint {
  text: string;
  isGood: boolean;
}

/** What to do for a better photo, the most important first. It never keeps anybody from taking it. */
export function hintFor({ hasSlab, glare, sharpness }: Look): Hint {
  if (!hasSlab) return { text: 'Fit the slab into the frame.', isGood: false };
  if (glare > GLARE) {
    return { text: 'Light is on the label. Tilt the slab a little.', isGood: false };
  }
  if (sharpness < SHARP) return { text: 'Hold still.', isGood: false };
  return { text: 'Good. Take the photo.', isGood: true };
}
