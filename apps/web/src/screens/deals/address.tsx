'use client';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { toast } from '../../parts/toast.tsx';
import { usePayments } from '../../person.tsx';
import { back } from '../../router.tsx';
import { AddressForm, useAddressOf } from './AddressForm.tsx';
import { PaymentsOff } from './PaymentsOff.tsx';

export default function AddressPage() {
  const payments = usePayments();
  const { saved, isMissing } = useAddressOf('now');
  // A card that comes back needs one, also when nobody can buy anything new.
  if (!payments && saved.data === undefined) return <PaymentsOff />;

  const form = (
    <div className="stack narrow">
      <p>Here you get the cards that you buy online, and cards that come back to you.</p>
      <AddressForm
        address={saved.data}
        onSaved={() => {
          toast('Address saved.');
          back('/account');
        }}
      />
      <p className="muted">
        Only the other side of a sale reads it: a seller once you have paid, and a buyer who sends a
        card back. When there is a problem with a sale, we see the city and the ZIP code. What you
        have bought already goes to the address that you had then.
      </p>
    </div>
  );
  return (
    <Frame title="Address" back="/account">
      {isMissing ? form : <Loaded by={saved}>{() => form}</Loaded>}
    </Frame>
  );
}
