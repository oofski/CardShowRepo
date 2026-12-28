'use client';
import { Button, useIsOffline } from '../../parts/Button.tsx';
import { money } from '../../text/money.ts';

interface YesSoldProps {
  /** As in the field above. */
  cents: number | null | undefined;
  isBusy?: boolean;
  isDisabled?: boolean;
}

/** The last word before a sale, which is final. */
export function YesSold({ cents, ...button }: YesSoldProps) {
  const isOffline = useIsOffline();
  return (
    <>
      <p>
        This cannot be taken back.
        {isOffline && ' You can still change it until it is sent.'}
      </p>
      <Button kind="main" isSubmit {...button}>
        Yes, sold{typeof cents === 'number' && ` for ${money(cents)}`}
      </Button>
    </>
  );
}
