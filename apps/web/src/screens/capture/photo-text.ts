import type { PhotoWarning } from '@app/domain';

import type { Answer } from '../../api/call.ts';
import { otherText } from '../../api/refusals.ts';
import type { AddEntry, Entry } from '../../offline/entries.ts';

type Item = Answer<'GET /v1/items/{itemId}'>;
export type Photo = Item['photos'][number];
export type Side = Photo['kind'];

export const WARNINGS: Record<PhotoWarning, string> = {
  too_small: 'The slab is small in the photo. Come closer.',
  blurred: 'The label is blurred. Hold still and take it again.',
  no_label: 'We cannot see the label. Is this the right side?',
  glare: 'Light covers a part of it. Tilt the slab a little.',
  grainy: 'The photo is grainy. More light helps.',
};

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

/** Also without a reason: a photo can be crooked or ugly, and only a person sees that. */
export const waysOf = ({ kind, status, checks }: Photo, slab: Item['slab']): Way[] =>
  kind === 'other' || status !== 'ready' ? [] : slab && checks ? ['corners', 'again'] : ['again'];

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
    const text = 'We are not sure where the slab is. Show us its four corners.';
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
