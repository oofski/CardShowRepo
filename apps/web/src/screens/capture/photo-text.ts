import type { PhotoWarning } from '@app/domain';
import type { LightCheck, Shape } from '@app/slab';

import type { Answer } from '../../api/call.ts';
import { otherText } from '../../api/refusals.ts';
import type { CoveredPlace, Mended } from '../../capture/worker.ts';
import type { AddEntry, Entry } from '../../offline/entries.ts';

type Item = Answer<'GET /v1/items/{itemId}'>;
export type Photo = Item['photos'][number];
export type Side = Photo['kind'];

export const WARNINGS: Record<PhotoWarning, string> = {
  too_small: 'It is small in the photo. Come closer.',
  blurred: 'The label is blurred. Hold still and take it again.',
  no_label: 'We cannot see the label. Is this the right side?',
  glare: 'Light covers a part of it. Tilt the slab a little.',
  grainy: 'The photo is grainy. More light helps.',
};

/**
 * What is wrong with the light of a photo, before it goes out. One thing at a time, and undefined when nobody has to take
 * it again. The server has no such warning.
 */
export function lightWarning(light: LightCheck | undefined, shape: Shape): string | undefined {
  if (light?.isDark) return 'The photo is too dark. Go to a brighter place.';
  if (light?.shadow !== 'left') return undefined;
  return `There is a shadow on the ${shape}. Turn so that the light falls on all of it.`;
}
/** Only a person can say whether we have done that well. */
export const LIGHTENED = 'We lightened a shadow. Is the picture right?';

/** Where a light covers the card, in words. */
export function whereIsLight(covered: readonly CoveredPlace[]): string {
  const places = covered.map(({ x, y }) => {
    const across = x < 0.34 ? 'left' : x > 0.66 ? 'right' : undefined;
    const down = y < 0.34 ? 'top' : y > 0.66 ? 'bottom' : undefined;
    const both = [down, across].filter((one) => one !== undefined);
    return both.length === 0 ? 'in the middle' : `at the ${both.join(' ')}`;
  });
  return [...new Set(places)].slice(0, 2).join(' and ');
}

/** What the app says when a second photo could not help. */
export const NOT_MENDED: Record<Extract<Mended, { problem: string }>['problem'], string> = {
  no_card: 'We cannot find the card on the second photo. Show all of it, with some room around it.',
  other_card: 'The second photo does not show the same side of this card. The first one stays.',
  other_colours:
    'The second photo shows other colours. It has to be the same card, in the same light. The first one stays.',
  blurred: 'The second photo is blurred. Hold the phone still until it is sharp.',
  not_aligned:
    'The second photo does not fit on the first one. Hold the phone still, and as straight as before.',
  same_place:
    'Light or a finger is over the same place again. Tilt the card a little more, and hold it at its edges.',
};
export const TILT_IT = 'Turn off the light of the phone, and tilt the card a little.';

export const SIDE_NAMES: Record<Side, string> = {
  front: 'Front',
  back: 'Back',
  other: 'Another photo',
};

const BOTH: readonly Side[] = ['front', 'back'];
/** What is still to be photographed of a card. `there`: all sides that it has. */
export const missingSides = (there: readonly Side[]): readonly Side[] =>
  BOTH.filter((side) => !there.includes(side));

/** The photos of a card that this phone has just added, and the sides to take next: when none is missing, both again. */
export function photosOfNew(waiting: readonly Entry[], { id, itemId }: AddEntry) {
  const there = waiting.flatMap((one) => {
    if (one.kind !== 'photo') return [];
    const isIts = 'addId' in one.item ? one.item.addId === id : one.item.itemId === itemId;
    return isIts ? [one.side] : [];
  });
  const missing = missingSides(there);
  return { count: there.length, next: missing.length === 0 ? BOTH : missing };
}

/**
 * The photos for the page of a card. The API has a place for each one before its file is there, and it keeps a refused
 * one for some days. Nobody needs that once they have taken the same side again. `unsent`: what waits on this phone.
 */
export function toShow(photos: readonly Photo[], unsent: readonly Side[]): Photo[] {
  const there = photos.filter(({ status }) => status !== 'waiting');
  const isTakenAgain = ({ kind, createdAt }: Photo) =>
    kind !== 'other' &&
    (unsent.includes(kind) || there.some((one) => one.kind === kind && one.createdAt > createdAt));
  return there.filter((photo) => photo.status !== 'rejected' || !isTakenAgain(photo));
}

/** What somebody can do about a photo. */
export type Way = 'corners' | 'confirm' | 'number' | 'again';
export interface PhotoNote {
  kind: 'info' | 'good' | 'warn' | 'bad';
  text: string;
  ways: Way[];
}

/** Whether its picture can be made again. The examples of the test world are finished files, without a photo behind them. */
export const hasOriginal = ({ links }: Photo): boolean => links === null || links.original !== null;

/** Also without a reason: a photo can be crooked or ugly, and only a person sees that. */
export function waysOf(photo: Photo): Way[] {
  const { kind, status, checks } = photo;
  if (kind === 'other' || status !== 'ready') return [];
  return checks && hasOriginal(photo) ? ['corners', 'again'] : ['again'];
}

/** What there is to say about a photo, the most important first. */
export function notesOf(photo: Photo, slab: Item['slab']): PhotoNote[] {
  const { status, problem, checks, certCheck } = photo;
  if (status === 'waiting') return [];
  if (status === 'processing') {
    return [{ kind: 'info', text: 'We are making the picture.', ways: [] }];
  }
  if (status === 'rejected') {
    return [{ kind: 'bad', text: otherText('photo', problem ?? ''), ways: ['again'] }];
  }
  const notes: PhotoNote[] = [];
  if (certCheck === 'differs') {
    // Nobody can accept it: one of the two is wrong.
    const text = 'This photo shows another number. Is it the right slab, or a sticker?';
    notes.push({ kind: 'bad', text, ways: ['again', 'number'] });
  }
  const { cornerState, warnings = [] } = checks ?? {};
  if (cornerState === 'unsure' || cornerState === 'not_found') {
    const text = `We are not sure where the ${slab ? 'slab' : 'card'} is. Show us its four corners.`;
    notes.push({ kind: 'warn', text, ways: ['corners', 'again'] });
    // After that we can see more.
  } else if (certCheck === 'unreadable' && slab?.certNumber) {
    const text = `We cannot read the number here. Is it ${slab.grader} ${slab.certNumber} on the label?`;
    notes.push({ kind: 'warn', text, ways: ['confirm', 'again'] });
  }
  for (const warning of warnings) {
    notes.push({ kind: 'warn', text: WARNINGS[warning], ways: ['again'] });
  }
  if (certCheck === 'match') {
    notes.push({ kind: 'good', text: 'The code in the photo has this number.', ways: [] });
  }
  if (certCheck === 'confirmed') {
    notes.push({ kind: 'good', text: 'You have compared the number.', ways: [] });
  }
  return notes;
}
