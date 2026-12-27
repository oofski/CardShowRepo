import type { PhotoWarning } from '@app/domain';

import type { Answer } from '../../api/call.ts';
import { otherText } from '../../api/refusals.ts';

type Item = Answer<'GET /v1/items/{itemId}'>;
export type Photo = Item['photos'][number];

export const WARNINGS: Record<PhotoWarning, string> = {
  too_small: 'The slab is small in the photo. Come closer.',
  blurred: 'The label is blurred. Hold still and take it again.',
  no_label: 'We cannot see the label. Is this the right side?',
  glare: 'Light covers a part of it. Tilt the slab a little.',
  grainy: 'The photo is grainy. More light helps.',
};

export const SIDE_NAMES: Record<Photo['kind'], string> = {
  front: 'Front',
  back: 'Back',
  other: 'Another photo',
};

/** What somebody can do about a photo. */
export type Way = 'corners' | 'confirm' | 'number' | 'again';
export interface PhotoNote {
  kind: 'info' | 'good' | 'warn' | 'bad';
  text: string;
  ways: Way[];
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
