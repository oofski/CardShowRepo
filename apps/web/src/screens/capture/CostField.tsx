'use client';
import { useState } from 'react';

import { Button } from '../../parts/Button.tsx';
import { MoneyField } from '../../parts/Field.tsx';

interface CostFieldProps {
  cents: number | null | undefined;
  /** There is one already, saved or typed before. Then it is hidden, because a buyer can stand next to the seller. */
  isHidden: boolean;
  onCents: (cents: number | null | undefined) => void;
  problem?: string | undefined;
  now?: string | undefined;
}

/** What the owner has paid. Nobody else gets this field. */
export function CostField({ isHidden, ...props }: CostFieldProps) {
  const [isShown, setShown] = useState(!isHidden);
  if (isShown) return <MoneyField label="Your cost" hint="Only you see this" {...props} />;
  return (
    <div className="line">
      <p>
        <b>Your cost</b> <span aria-label="hidden">••••</span>
      </p>
      <Button onTap={() => setShown(true)}>Show</Button>
    </div>
  );
}
