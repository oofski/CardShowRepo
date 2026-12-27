'use client';
import { useState } from 'react';

import { Button } from '../../src/parts/Button.tsx';
import { Field } from '../../src/parts/Field.tsx';
import { Sheet } from '../../src/parts/Sheet.tsx';
import type { ConfirmSheet as Real } from '../../src/screens/people/ConfirmSheet.tsx';
import { useServices } from '../../src/services.tsx';

/** In place of the sheet of the account: adds a phone number with its code, and nothing else. */
export const ConfirmSheet: typeof Real = ({ isOpen, onClose, onDone }) => {
  const { auth, call } = useServices();
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const confirm = async () => {
    await auth.confirmContact({ phone }, code);
    await call('GET /v1/me');
    onDone();
  };
  return (
    <Sheet title="Confirm it is you" isOpen={isOpen} onClose={onClose}>
      <Field label="Phone number" value={phone} onValue={setPhone} />
      <Button onTap={() => auth.addContact({ phone })}>Send the code</Button>
      <Field label="Code" value={code} onValue={setCode} />
      <Button onTap={confirm}>Go on</Button>
    </Sheet>
  );
};
