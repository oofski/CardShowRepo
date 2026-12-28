'use client';
import { useState } from 'react';

import { problemsOf, refusalText } from '../../api/refusals.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { safePath } from '../../auth/steps.ts';
import { Button } from '../../parts/Button.tsx';
import { Tick } from '../../parts/Choice.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { useAddress } from '../../router.tsx';
import { Legal } from './Legal.tsx';
import { SignOut } from './SignOut.tsx';
import { WishNote } from './WishNote.tsx';
import './people.css';

/** The first time only. The app goes on by itself as soon as the API knows them. */
export default function Welcome() {
  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  /** The age and not a yes: the API can want another one by the time that they send it. */
  const [tickedAge, setTickedAge] = useState<number>();
  const next = safePath(useAddress().query.get('next'));
  const settings = useAnswer('GET /v1/settings', {});
  const age = settings.data?.minimumAge;
  const isOldEnough = age !== undefined && tickedAge === age;
  const create = useSend('POST /v1/me', { refresh: ['GET /v1/me', 'GET /v1/settings'] });
  const { error, isSending, send } = create;
  const problems = problemsOf(error, { age });
  const isTaken = error?.code === 'handle_taken';

  return (
    <Frame title="Choose your name" back="/cards">
      <div className="narrow stack">
        <WishNote next={next} />
        <Form
          error={error}
          onSend={() =>
            // The document names the age of today, and the API says which one it takes.
            age && send({ body: { handle, displayName, confirmedAge: age as 18 } })
          }
        >
          <div className="handle">
            <Field
              label="Short name"
              hint="3 to 20 small letters, numbers and _. It cannot be changed later."
              autoCapitalize="none"
              autoComplete="username"
              isRequired
              value={handle}
              onValue={(value) => setHandle(value.trim().toLowerCase().replace(/^@/, ''))}
              problem={isTaken ? refusalText(create.route, error).text : problems('/handle')}
            />
          </div>
          <Field
            label="Your name or the name of your shop"
            hint="Everyone sees it."
            autoComplete="name"
            isRequired
            value={displayName}
            onValue={setDisplayName}
            problem={problems('/displayName')}
          />
          {age === undefined ? (
            <Loaded by={settings}>{() => null}</Loaded>
          ) : (
            <Tick
              label={`I am ${age} or older`}
              hint="You have to confirm this to go on."
              isOn={isOldEnough}
              onChange={(isOn) => setTickedAge(isOn ? age : undefined)}
              problem={problems('/confirmedAge')}
            />
          )}
          {!isTaken && <Refused by={create} />}
          <Legal />
          <Button kind="main" isSubmit isBusy={isSending} isDisabled={!isOldEnough}>
            Create my account
          </Button>
          <SignOut />
        </Form>
      </div>
    </Frame>
  );
}
