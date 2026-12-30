import type { Transaction } from './pool.ts';
import { auditLog } from './schema/index.ts';

export interface Change {
  /** null = the system. */
  actorId: string | null;
  action: string;
  entity:
    | 'user'
    | 'seller_account'
    | 'item'
    | 'show'
    | 'booth'
    | 'offer'
    | 'bid'
    | 'expense'
    | 'block'
    | 'sale'
    | 'dispute'
    | 'rating'
    | 'notice'
    | 'report'
    | 'card'
    | 'thread'
    | 'subscription'
    | 'waitlist'
    | 'change'
    | 'test_pair';
  entityId: string;
  /** Only the fields that changed. No contact details, addresses or message texts. */
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

/** Postgres takes 65,535 values in one statement. */
const ROWS_PER_STATEMENT = 1_000;

/** Takes a transaction, so that a change and its record are saved together or not at all. */
export async function writeAudit(tx: Transaction, change: Change | Change[]): Promise<void> {
  const changes = Array.isArray(change) ? change : [change];
  for (let start = 0; start < changes.length; start += ROWS_PER_STATEMENT) {
    await tx.insert(auditLog).values(changes.slice(start, start + ROWS_PER_STATEMENT));
  }
}
