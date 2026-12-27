'use client';
import { useState } from 'react';

import { AuthError, type Contact } from '../../auth/session.ts';
import { readSignIn, safePath, saveSignIn } from '../../auth/steps.ts';
import { Button } from '../../parts/Button.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Note } from '../../parts/Note.tsx';
import { replace, useAddress } from '../../router.tsx';
import { useServices } from '../../services.tsx';

const readTo = (typed: string): Contact =>
  typed.includes('@') ? { email: typed.trim() } : { phone: typed.replaceAll(/[^\d+]/g, '') };

export default function SignIn() {
  const { auth } = useServices();
  const { query } = useAddress();
  const next = safePath(query.get('next'));
  const [to, setTo] = useState(() => readSignIn()?.to);
  const [typed, setTyped] = useState('');
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string>();
  const [isBusy, setBusy] = useState(false);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      if (!(error instanceof AuthError)) throw error;
      const isWrong = error.code === 'otp_expired';
      setProblem(isWrong ? 'This code is not right, or too old.' : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }
  const sendCode = () =>
    run(async () => {
      const contact = readTo(typed);
      await auth.sendCode(contact);
      saveSignIn({ ...readSignIn(), next, to: contact, sentAt: Date.now() });
      setTo(contact);
    });
  const confirm = () =>
    run(async () => {
      if (to === undefined) return;
      await auth.confirmCode(to, code.trim());
      replace(next);
    });

  return (
    <Frame title="Sign in or sign up" back="/cards">
      {to === undefined ? (
        <Form onSend={sendCode}>
          <p>We send you a code. There is no password.</p>
          <Field
            label="Email or phone number"
            value={typed}
            onValue={setTyped}
            autoComplete="email"
            autoCapitalize="none"
            isRequired
          />
          <Button kind="main" isSubmit isBusy={isBusy}>
            Send the code
          </Button>
        </Form>
      ) : (
        <Form onSend={confirm}>
          <p>Type the numbers that we sent to {'email' in to ? to.email : to.phone}</p>
          <Field
            label="Code"
            value={code}
            onValue={setCode}
            inputMode="numeric"
            autoComplete="one-time-code"
            isRequired
          />
          <Button kind="main" isSubmit isBusy={isBusy}>
            Go on
          </Button>
          <Button onTap={() => setTo(undefined)}>Use another address</Button>
        </Form>
      )}
      {problem && <Note kind="bad" text={problem} />}
    </Frame>
  );
}
