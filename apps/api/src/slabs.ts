import type { items, publicSales } from '@app/db';
import { cleanGrade, type Grader, GRADERS, type Slab } from '@app/domain';
import { and, eq, isNull, type SQL } from 'drizzle-orm';
import { z } from 'zod';

import { badQuery } from './errors.ts';

/** The filter for the copies of one card. */
export const slabQuerySchema = {
  grader: z.enum(GRADERS).optional().describe('Only together with grade'),
  grade: z.string().max(40).optional().describe('10, 9.5 or 10 Black Label'),
  raw: z.literal('true').optional().describe('Only cards without a slab. Not with a grade'),
};
export interface SlabQuery {
  grader?: Grader | undefined;
  grade?: string | undefined;
  raw?: 'true' | undefined;
}

/** Which copies a request asks for. null = those without a slab. undefined = all. */
export function readSlabQuery({ grader, grade, raw }: SlabQuery): Slab | null | undefined {
  if (grader === undefined && grade === undefined) return raw === undefined ? undefined : null;
  if (raw !== undefined) throw badQuery('/raw', 'not_with_a_grade');
  if (grader === undefined) throw badQuery('/grader', 'required');
  if (grade === undefined) throw badQuery('/grade', 'required');
  const known = cleanGrade(grader, grade);
  if (known === undefined) throw badQuery('/grade', 'not_a_grade');
  return { grader, grade: known };
}

/** The rows with this slab. It compares the whole grade: a 9 is not a 9 OC. */
export function hasSlab(
  table: typeof items | typeof publicSales,
  slab: Slab | null | undefined,
): SQL | undefined {
  if (slab === undefined) return undefined;
  if (slab === null) return isNull(table.grader);
  return and(eq(table.grader, slab.grader), eq(table.grade, slab.grade));
}

/** null = a card without a slab, or a box. */
export const slabOf = ({ grader, grade }: { grader: Grader | null; grade: string | null }) =>
  grader === null || grade === null ? null : { grader, grade };
