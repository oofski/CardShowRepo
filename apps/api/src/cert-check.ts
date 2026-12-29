import { businessConfig } from '@app/config';
import { type Database, items, takeCall } from '@app/db';
import { cleanGrade, type Grader } from '@app/domain';
import { type CertAnswer, type GraderProvider, ProviderUnavailableError } from '@app/providers';
import { eq } from 'drizzle-orm';

import { HttpError } from './errors.ts';
import { noSuchItem } from './items.ts';

/** The app waits for 20 seconds. */
const LONGEST_MS = 8_000;

export interface CertCheck {
  grader: Grader;
  certNumber: string;
  status: CertAnswer['status'];
  grade: string | null;
  gradeFits: boolean | null;
}

/**
 * Asks the grader about the saved number of an item, once. The answer is for whoever has asked and for nobody else:
 * no grader has allowed us to save it (Q3), so nothing of it goes into a table, a job, the log or the report of an error.
 */
export async function checkCert(
  db: Database,
  graders: readonly GraderProvider[],
  itemId: string,
): Promise<CertCheck> {
  const { grader, certNumber, grade } = items;
  const [item] = await db
    .select({ grader, certNumber, grade })
    .from(items)
    .where(eq(items.id, itemId));
  if (item === undefined) throw noSuchItem();
  const provider = graders.find((one) => one.grader === item.grader);
  if (item.grader !== null && provider === undefined) {
    throw new HttpError(409, 'check_off', 'Nobody can check a number with this grader right now');
  }
  if (provider === undefined || item.certNumber === null) {
    throw new HttpError(409, 'no_number', 'Save the number of the slab first');
  }
  if (!(await takeCall(db, provider.grader, businessConfig.certLookupsPerDay))) {
    throw new HttpError(409, 'check_limit', 'All checks of today are used. Try again tomorrow');
  }
  const { status, record } = await ask(provider, item.certNumber);
  const said = record?.grade ?? null;
  const known = said === null ? undefined : cleanGrade(provider.grader, said);
  return {
    grader: provider.grader,
    certNumber: item.certNumber,
    status,
    grade: known ?? said,
    gradeFits: known === undefined || item.grade === null ? null : known === item.grade,
  };
}

/** What the grader throws stays here, because it can have a part of the answer in it. */
async function ask(provider: GraderProvider, certNumber: string): Promise<CertAnswer> {
  const signal = AbortSignal.timeout(LONGEST_MS);
  try {
    return await provider.lookUp(certNumber, signal);
  } catch {
    const name = signal.aborted ? 'NoAnswerInTime' : 'NoClearAnswer';
    throw new ProviderUnavailableError(provider.grader, Object.assign(new Error(name), { name }));
  }
}
