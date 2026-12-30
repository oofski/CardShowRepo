import { useAnswer } from '../../api/use-answer.ts';
import type { Show } from '../../api/schema.ts';
import { useMe } from '../../person.tsx';
import { useChosenShow } from '../browse/the-show.ts';
import { pickShow } from './show-now.ts';

/**
 * The show where this phone is, or the next one. Undefined when several are on and nobody has said at which one they are, and
 * as long as nobody knows. What waits for a person has them all, so this asks nothing more.
 */
export function usePresentShow(isAsked = true): Show | undefined {
  const isIn = useMe() !== undefined && isAsked;
  const waiting = useAnswer('GET /v1/me/waiting', isIn ? {} : 'skip').data;
  const [chosen] = useChosenShow();
  return pickShow(waiting?.shows ?? [], chosen).show;
}
