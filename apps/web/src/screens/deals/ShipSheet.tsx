'use client';
import { useState } from 'react';

import type { SaleDetail } from '../../api/schema.ts';
import { problemsOf } from '../../api/refusals.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Tick } from '../../parts/Choice.tsx';
import { Field, Select } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { carrierName, CARRIERS } from '../../text/states.ts';
import { useIsHere } from '../../here.ts';

type Parcel = NonNullable<SaleDetail['shipment']>;

interface ShipSheetProps {
  saleId: string;
  /** What was typed before, to correct it. */
  parcel: Parcel | null;
  isOpen: boolean;
  onClose: () => void;
}

/** Says that a card is on its way, to the buyer or back to the seller. */
export function ShipSheet({ isOpen, onClose, ...form }: ShipSheetProps) {
  const title = form.parcel === null ? 'Tracking number' : 'Correct the number';
  return (
    <Sheet title={title} isOpen={isOpen} onClose={onClose}>
      <ShipForm {...form} onDone={onClose} />
    </Sheet>
  );
}

function ShipForm({
  saleId,
  parcel,
  onDone,
}: Pick<ShipSheetProps, 'saleId' | 'parcel'> & { onDone: () => void }) {
  const [carrier, setCarrier] = useState(parcel?.carrier);
  const [number, setNumber] = useState(parcel?.trackingNumber ?? '');
  const [isSigned, setSigned] = useState(false);
  const [isAsked, setAsked] = useState(false);
  const ship = useSend('POST /v1/sales/{saleId}/shipment', {
    refresh: ['GET /v1/sales/{saleId}', 'GET /v1/sales', 'GET /v1/deals'],
  });
  const problems = problemsOf(ship.error, { carrier: carrier && carrierName(carrier) });
  const isHere = useIsHere();
  // Only the API knows which cards need one.
  const needsSignature = ship.error?.code === 'signature_required' || isSigned;

  async function send() {
    setAsked(true);
    if (carrier === undefined) return;
    const { answer } = await ship.send({
      path: { saleId },
      body: { carrier, trackingNumber: number, ...(isSigned && { signatureOrdered: true }) },
    });
    if (answer === undefined) return;
    toast('The number is saved.');
    if (isHere.current) onDone();
  }
  return (
    <Form onSend={send} error={ship.error}>
      <p>You get it at the post office or in the shop of the carrier. It stands on the receipt.</p>
      <Select
        label="Who brings it?"
        empty="Choose a carrier"
        value={carrier ?? ''}
        onValue={setCarrier}
        options={Object.entries(CARRIERS).map(([value, label]) => ({
          value: value as Parcel['carrier'], // Object.entries() does not know the keys
          label,
        }))}
        problem={isAsked && carrier === undefined ? 'Please choose one.' : problems('/carrier')}
      />
      <Field
        label="Tracking number"
        isRequired
        autoCapitalize="characters"
        value={number}
        onValue={setNumber}
        problem={problems('/trackingNumber')}
      />
      {needsSignature && (
        <Tick
          label="I have ordered a signature"
          hint="Somebody has to sign for this parcel at the door"
          isOn={isSigned}
          onChange={setSigned}
        />
      )}
      <Refused by={ship} onAgain={send} />
      <Button kind="main" isSubmit isBusy={ship.isSending} needsConnection>
        Save the number
      </Button>
    </Form>
  );
}
