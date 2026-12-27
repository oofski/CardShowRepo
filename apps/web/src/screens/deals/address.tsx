'use client';
import { useAnswer } from '../../api/use-answer.ts';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { toast } from '../../parts/toast.tsx';
import { usePayments } from '../../person.tsx';
import { back } from '../../router.tsx';
import { AddressForm } from './AddressForm.tsx';
import { PaymentsOff } from './PaymentsOff.tsx';

export default function AddressPage() {
  const payments = usePayments();
  const saved = useAnswer('GET /v1/me/address', {});
  const isMissing = saved.error?.code === 'not_found';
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
        Only a seller reads it, once you have paid them. What you have bought already goes to the
        address that you had then.
      </p>
    </div>
  );
  return (
    <Frame title="Address" back="/account">
      {isMissing ? form : <Loaded by={saved}>{() => form}</Loaded>}
    </Frame>
  );
}
