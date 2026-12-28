import type { Grader } from '@app/domain';

import { otherText } from '../api/refusals.ts';
import { within } from '../within.ts';
import { createAcceptor, type Scanned } from './accept.ts';
import type { Reader } from './reader.ts';
import { ANSWER_MS, LONG_SIDE } from './settings.ts';
import { NoPhoto, shrink } from './shrink.ts';

/** Three sizes, because a bare number has to be read three times. */
const SHARES = [1, 0.8, 0.6];

/** The code in a photo that the phone's own camera has taken. A text says why there is none. */
export async function readPhoto(
  file: File,
  { reader, what, grader }: { reader: Reader; what: Scanned['what']; grader: Grader | undefined },
): Promise<Scanned | string> {
  try {
    const { file: photo, width } = await shrink(file, LONG_SIDE);
    const acceptor = createAcceptor();
    for (const [turn, share] of SHARES.entries()) {
      const picture = await createImageBitmap(photo);
      const size = Math.round(width * share);
      const codes = await within(ANSWER_MS, reader.ask('read', { picture, what, width: size }));
      const scanned = acceptor.read(codes, turn, what, grader);
      if (scanned) return scanned;
    }
    return 'We cannot read a code in this photo. Type the number instead.';
  } catch (error) {
    if (error instanceof NoPhoto) return otherText('photo', error.problem);
    return 'The scanner did not load. Type the number, or try again with a connection.';
  }
}
