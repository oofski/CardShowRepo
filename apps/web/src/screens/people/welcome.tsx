'use client';
import { useState } from 'react';

import { problemsOf, refusalText } from '../../api/refusals.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { safePath } from '../../auth/steps.ts';
import { legalDay } from '../../legal.ts';
import { Button } from '../../parts/Button.tsx';
import { Choice, Tick } from '../../parts/Choice.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { chooseSide } from '../../person.tsx';
import { useAddress } from '../../router.tsx';
import type { Side } from '../../side.ts';
import { Legal, LegalLink, useLegal } from './Legal.tsx';
import { SignOut } from './SignOut.tsx';
import { WishNote } from './WishNote.tsx';
import './people.css';

/** The first time only. The app goes on by itself as soon as the API knows them. */
export default function Welcome() {
  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [side, setSide] = useState<Side>('buyer');
  /** The age and not a yes: the API can want another one by the time that they send it. */
  const [tickedAge, setTickedAge] = useState<number>();
  /** The version that they had in front of them, for the same reason. It is never ticked by us. */
  const [tickedTerms, setTickedTerms] = useState<string>();
  const { terms, privacy } = useLegal();
  const hasAgreed = terms === undefined || tickedTerms === terms;
  const next = safePath(useAddress().query.get('next'));
  const settings = useAnswer('GET /v1/settings', {});
  const age = settings.data?.minimumAge;
  const isOldEnough = age !== undefined && tickedAge === age;
  const create = useSend('POST /v1/me', { refresh: ['GET /v1/me', 'GET /v1/settings'] });
  const { error, isSending, send } = create;
  const problems = problemsOf(error, { age });
  const isTaken = error?.code === 'handle_taken';
  const make = () => {
    // The document names the age of today, and the API says which one it takes.
    if (age === undefined) return;
    // Before the answer, because the app goes on as soon as it knows them. Until then nobody sees it.
    chooseSide(side, false);
    return send({
      body: { handle, displayName, confirmedAge: age as 18, termsAgreed: terms && tickedTerms },
    });
  };

  return (
    <Frame title="Choose your name" back="/cards">
      <div className="narrow stack">
        <WishNote next={next} />
        <Form error={error} onSend={make}>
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
          <div className="stack tight">
            <Choice
              legend="What do you want to do first?"
              value={side}
              onValue={setSide}
              options={[
                { value: 'buyer', label: 'I mostly buy' },
                { value: 'seller', label: 'I mostly sell' },
              ]}
            />
            <p className="muted">You can switch at any time.</p>
          </div>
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
          {terms === undefined ? (
            <Legal />
          ) : (
            <div>
              <Tick
                label="I agree to the terms"
                hint={`Those of ${legalDay(terms)}.`}
                isOn={hasAgreed}
                onChange={(isOn) => setTickedTerms(isOn ? terms : undefined)}
                problem={problems('/termsAgreed')}
              />
              <div className="line start">
                <LegalLink to={`/terms/${terms}`}>Read the terms</LegalLink>
                {privacy && <LegalLink to="/privacy">What we do with your data</LegalLink>}
              </div>
            </div>
          )}
          {!isTaken && <Refused by={create} />}
          <Button kind="main" isSubmit isBusy={isSending} isDisabled={!isOldEnough || !hasAgreed}>
            Create my account
          </Button>
          <SignOut />
        </Form>
      </div>
    </Frame>
  );
}
