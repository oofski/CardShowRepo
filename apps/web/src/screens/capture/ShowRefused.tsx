'use client';
import type { Send } from '../../api/use-send.ts';
import { refusalText } from '../../api/refusals.ts';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';

/** Nobody has to send these. Then they need neither a photo nor a payout check. */
const MAY_BE_ALONE = new Set(['photo_required', 'payments_off', 'payouts_required']);

interface ShowRefusedProps {
  by: Send<'PATCH /v1/items/{itemId}'>;
  isOwner: boolean;
  /** Shows it for the table, and nobody can buy it online. */
  onAlone: () => unknown;
}

/** Everything is saved, but others cannot see the card, and why. */
export function ShowRefused({ by, isOwner, onAlone }: ShowRefusedProps) {
  const { error, isSending } = by;
  if (error === undefined) return null;
  // No connection, a wait, or somebody who was quicker.
  if (error.status !== 409 || error.code === 'version_conflict') return <Refused by={by} />;
  const { text, todo } = refusalText(by.route, error);
  // Only the owner gets to the plan and to the payouts.
  const action = todo && isOwner && { label: todo.label, href: todo.href };
  return (
    <div className="stack tight">
      <Note kind="warn" text={`${text} The rest is saved.`} {...(action && { action })} />
      {MAY_BE_ALONE.has(error.code) && (
        <Button isBusy={isSending} needsConnection onTap={onAlone}>
          Yes, for the table only
        </Button>
      )}
    </div>
  );
}
