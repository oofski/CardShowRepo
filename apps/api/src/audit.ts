import { auditLog, type Transaction } from '@app/db';

export interface Change {
  /** null = the system. */
  actorId: string | null;
  action: string;
  entity: 'user' | 'seller_account' | 'item' | 'show' | 'booth';
  entityId: string;
  /** Only the fields that changed. No contact details, addresses or message texts. */
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

/** Takes a transaction, so that a change and its record are saved together or not at all. */
export async function writeAudit(tx: Transaction, change: Change | Change[]): Promise<void> {
  await tx.insert(auditLog).values(Array.isArray(change) ? change : [change]);
}
