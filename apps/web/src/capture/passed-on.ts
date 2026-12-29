import { cleanCertNumber, type Grader, GRADERS } from '@app/domain';

import { signedInId } from '../auth/session.ts';

interface PassedOn {
  grader: Grader;
  /** As cleanCertNumber() gives it. */
  certNumber: string;
}

/**
 * A slab that somebody has looked up and wants in their shop, on its way to the scanner. Only one, only in this tab, and
 * for as long as somebody needs to sign in and to open a shop. It is no item yet, and nobody else hears of it.
 */
const KEY = 'passed-on';
const KEPT_MS = 60 * 60_000;

export function passOn({ grader, certNumber }: PassedOn): void {
  const parts = [grader, certNumber, Date.now(), signedInId()];
  try {
    sessionStorage.setItem(KEY, parts.join(' ').trim());
  } catch {
    // The phone is full. The scanner opens without it.
  }
}

/** What waits, without taking it. Anything may stand there, so it counts only when it is the number of a slab. */
export function peek(): PassedOn | undefined {
  const [name, text = '', at, by] = (sessionStorage.getItem(KEY) ?? '').split(' ');
  const grader = GRADERS.find((one) => one === name);
  const certNumber = grader && cleanCertNumber(grader, text);
  // Also when somebody has set the clock of the phone back.
  const isLate = !(Math.abs(Date.now() - Number(at)) < KEPT_MS);
  // Two people can use one phone at a show, one after the other. A visitor becomes the person who signs in.
  const isOfOther = by !== undefined && by !== signedInId();
  return grader && certNumber && !isLate && !isOfOther ? { grader, certNumber } : undefined;
}

/** Gives it once. */
export function take(): PassedOn | undefined {
  const slab = peek();
  sessionStorage.removeItem(KEY);
  return slab;
}
