import type { Grader } from '@app/domain';

/** What the label says, in the words of the grader. The seller confirms it (LIST-5). */
export interface CertRecord extends Record<string, string | null> {
  year: string | null;
  brand: string | null;
  cardNumber: string | null;
  player: string | null;
  variety: string | null;
  grade: string | null;
}

/**
 * found is never proof that the slab is real, because fakes copy real numbers (TRUST-4). inactive means
 * that the grader has withdrawn the number, for example after a theft: not the same as not_found.
 */
export type CertAnswer =
  | { status: 'found'; record: CertRecord }
  | { status: 'not_found' | 'inactive'; record: null };

/**
 * One grader that lets us look up certificates. There is none yet: PSA approves each app, and we have not
 * read its terms (question Q3). Everything works without one, and then nothing is checked.
 */
export interface GraderProvider {
  grader: Grader;
  /**
   * Throws when there is no clear answer, also when the signal ends it. Then we ask again later. Its error never has
   * anything of an answer in it.
   */
  lookUp(certNumber: string, signal: AbortSignal): Promise<CertAnswer>;
}
