import { GRADERS } from '@app/domain';

import { readFilters } from './filters.ts';
import type { Looked } from './WantSheet.tsx';

/** The grade that is chosen above the copies. Anybody can write another one into the address. */
export function lookedAt(query: URLSearchParams): Looked | undefined {
  const { grader, grade, raw } = readFilters(query);
  if (raw) return 'raw';
  const known = GRADERS.find((one) => one === grader);
  return known && { grader: known, grade: grade ?? null };
}
