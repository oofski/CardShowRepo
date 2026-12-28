'use client';
import type { Offer } from '../../api/schema.ts';
import { Choice } from '../../parts/Choice.tsx';
import { MoneyField } from '../../parts/Field.tsx';

/** What an online offer says besides its amount. */
export interface Terms {
  shippingPaidBy: Offer['you'];
  /** Only when the buyer pays for it. */
  shippingCents: number | null | undefined;
}
export const SELLER_SHIPS: Terms = { shippingPaidBy: 'seller', shippingCents: null };
export const termsOf = ({ shippingPaidBy, shippingCents }: Offer): Terms =>
  shippingPaidBy === 'buyer' ? { shippingPaidBy, shippingCents } : SELLER_SHIPS;

/** Undefined as long as the amount for shipping is missing. */
export function readTerms({ shippingPaidBy, shippingCents }: Terms) {
  if (shippingPaidBy === 'seller') return { shippingPaidBy };
  return typeof shippingCents === 'number' ? { shippingPaidBy, shippingCents } : undefined;
}

/** What the buyer pays in all. Undefined as long as an amount is missing, so that nobody reads less than they pay. */
export function chargeOf(
  cents: number | null | undefined,
  terms: ReturnType<typeof readTerms>,
): number | undefined {
  if (typeof cents !== 'number' || terms === undefined) return undefined;
  return cents + (terms.shippingPaidBy === 'buyer' ? terms.shippingCents : 0);
}

interface ShippingTermsProps {
  you: Offer['you'];
  terms: Terms;
  onTerms: (terms: Terms) => void;
  problem?: string | undefined;
}

export function ShippingTerms({ you, terms, onTerms, problem }: ShippingTermsProps) {
  const isBuyer = you === 'buyer';
  return (
    <>
      <Choice
        legend="Who pays for shipping?"
        value={terms.shippingPaidBy}
        onValue={(shippingPaidBy) => onTerms({ ...terms, shippingPaidBy })}
        options={[
          { value: 'seller', label: isBuyer ? 'The seller' : 'I do' },
          { value: 'buyer', label: isBuyer ? 'I do' : 'The buyer' },
        ]}
      />
      {terms.shippingPaidBy === 'buyer' && (
        <MoneyField
          label="Shipping"
          isRequired
          hint="On top of the price"
          cents={terms.shippingCents}
          onCents={(shippingCents) => onTerms({ ...terms, shippingCents })}
          problem={problem}
        />
      )}
    </>
  );
}
