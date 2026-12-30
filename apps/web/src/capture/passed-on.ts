import { cleanCertNumber, type Grader, GRADERS } from '@app/domain';

import { signedInId } from '../auth/session.ts';
import { inRoom } from '../world.ts';

interface PassedOn {
  grader: Grader;
  /** As cleanCertNumber() gives it. */
  certNumber: string;
}

/**
 * A slab that somebody has looked up and wants in their shop, on its way to the scanner. Only one, only in this tab, and
 * for as long as somebody needs to sign in and to open a shop. It is no item yet, and nobody else hears of it.
 */
const key = () => inRoom('passed-on');
const KEPT_MS = 60 * 60_000;

export function passOn({ grader, certNumber }: PassedOn, at: number = Date.now()): void {
  const parts = [grader, certNumber, at, signedInId()];
  try {
    sessionStorage.setItem(key(), parts.join(' ').trim());
  } catch {
    // The phone is full. The scanner opens without it.
  }
}

/**
 * What waits, without taking it. Anything may stand there, so it counts only when it is the number of a slab. That of a
 * visitor belongs to the first person who is signed in when this looks, and to nobody after them.
 */
export function peek(): PassedOn | undefined {
  const [name, text = '', at, by] = (sessionStorage.getItem(key()) ?? '').split(' ');
  const grader = GRADERS.find((one) => one === name);
  const certNumber = grader && cleanCertNumber(grader, text);
  // Also when somebody has set the clock of the phone back.
  const isLate = !(Math.abs(Date.now() - Number(at)) < KEPT_MS);
  // Two people can use one phone at a show, one after the other.
  const isOfOther = by !== undefined && by !== signedInId();
  if (!grader || !certNumber || isLate || isOfOther) return undefined;
  const slab = { grader, certNumber };
  if (by !== signedInId()) passOn(slab, Number(at));
  return slab;
}

/** Gives it once. */
export function take(): PassedOn | undefined {
  const slab = peek();
  sessionStorage.removeItem(key());
  return slab;
}
