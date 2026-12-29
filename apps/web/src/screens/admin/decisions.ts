import type { ReadRoute } from '../../api/call.ts';
import { usePayments } from '../../person.tsx';

/** What shows whether something is down, or somebody is locked. */
export const DECIDED_ABOUT = [
  'GET /v1/admin/items/{itemId}',
  'GET /v1/admin/reports/{reportId}',
  'GET /v1/admin/reports',
  'GET /v1/admin/notices',
  'GET /v1/admin/users/{handle}',
  'GET /v1/admin/overview',
  'POST /v1/admin/people/search',
  'GET /v1/collections/{handle}',
  'GET /v1/listings',
  'GET /v1/listings/{itemId}',
  'GET /v1/sellers/{handle}/ratings',
] as const satisfies ReadRoute[];

/** What happens to a card besides the message to its seller. */
export function useRemovalEffect(): string {
  const payments = usePayments();
  return (
    'Nobody finds the card any more, and open offers for it end. The seller keeps it and can correct it, but not show it.' +
    (payments ? ' A sale goes on, but the seller is not paid before one of us has decided.' : '')
  );
}

export const LOCK_EFFECT =
  'They and their team are locked out at once, and nobody sees their cards. Their sales go on. They can still read this message, and answer it.';
