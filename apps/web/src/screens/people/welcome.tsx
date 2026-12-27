'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { problemsOf } from '../../api/refusals.ts';
import { useSend } from '../../api/use-send.ts';
import { safePath } from '../../auth/steps.ts';
import { Button } from '../../parts/Button.tsx';
import { Tick } from '../../parts/Choice.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { replace, useAddress } from '../../router.tsx';

export default function Welcome() {
  const queries = useQueryClient();
  const { query } = useAddress();
  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [isOldEnough, setOldEnough] = useState(false);
  const create = useSend('POST /v1/me');
  const problems = problemsOf(create.error);

  async function send() {
    const { error } = await create.send({ body: { handle, displayName, confirmedAge: 18 } });
    // The answer to the first try got lost.
    if (error !== undefined && error.code !== 'account_exists') return;
    await queries.invalidateQueries({ queryKey: ['GET /v1/me'] });
    replace(safePath(query.get('next')));
  }
  return (
    <Frame title="Choose your name" back="/cards">
      <Form onSend={send} error={create.error}>
        <Field
          label="Short name"
          hint="3 to 20 small letters, numbers and _. It cannot be changed later."
          autoCapitalize="none"
          isRequired
          value={handle}
          onValue={setHandle}
          problem={problems('/handle')}
        />
        <Field
          label="Your name or the name of your shop"
          hint="Everyone sees it."
          isRequired
          value={displayName}
          onValue={setDisplayName}
          problem={problems('/displayName')}
        />
        <Tick label="I am 18 or older" isOn={isOldEnough} onChange={setOldEnough} />
        <Refused by={create} />
        <Button kind="main" isSubmit isBusy={create.isSending} isDisabled={!isOldEnough}>
          Create my account
        </Button>
      </Form>
    </Frame>
  );
}
