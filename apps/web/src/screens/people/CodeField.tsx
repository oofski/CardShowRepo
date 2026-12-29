'use client';
import { useState } from 'react';

import type { AuthError } from '../../auth/session.ts';
import { authText } from '../../auth/texts.ts';
import { Button } from '../../parts/Button.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Note } from '../../parts/Note.tsx';
import { useServices } from '../../services.tsx';
import { useFirstFocus } from './first-focus.ts';

/** Codes have 6 digits in a text message and in an app, and 8 in a mail. */
const LEAST_DIGITS = 6;

interface CodeFieldProps {
  error: AuthError | undefined;
  isAdding?: boolean;
  isBusy: boolean;
  onCode: (code: string) => Promise<unknown>;
}

/** Where somebody types a code, from a message or from their app for codes. */
export function CodeField({ error, isAdding = false, isBusy, onCode }: CodeFieldProps) {
  const { hasMailCodes } = useServices().app;
  const [code, setCode] = useState('');
  const place = useFirstFocus(true);
  const isWrong = error?.code === 'otp_expired' || error?.code.startsWith('mfa_verification_');
  return (
    <div ref={place}>
      <Form onSend={() => onCode(code)} error={isWrong && error}>
        <Field
          label="Code"
          inputMode="numeric"
          autoComplete="one-time-code"
          isRequired
          value={code}
          // Some mail apps copy it with a space.
          onValue={(value) => setCode(value.replaceAll(/\D/g, ''))}
          problem={isWrong && error ? authText(error, isAdding, hasMailCodes) : undefined}
        />
        {error && !isWrong && <Note kind="bad" text={authText(error, isAdding, hasMailCodes)} />}
        <Button kind="main" isSubmit isBusy={isBusy} isDisabled={code.length < LEAST_DIGITS}>
          Go on
        </Button>
      </Form>
    </div>
  );
}
