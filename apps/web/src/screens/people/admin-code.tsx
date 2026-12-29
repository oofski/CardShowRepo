'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useState } from 'react';

import { loadChanged } from '../../api/queries.ts';
import { countFactors, finishFactor, type NewFactor, startFactor } from '../../auth/factors.ts';
import { authText } from '../../auth/texts.ts';
import { Button } from '../../parts/Button.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loading } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { QrCode } from '../../parts/QrCode.tsx';
import { toast } from '../../parts/toast.tsx';
import { useMe } from '../../person.tsx';
import { run } from '../../run.ts';
import { useServices } from '../../services.tsx';
import { useUnsavedChoice } from '../../unsaved.ts';
import { useAuthWork } from './auth-work.ts';
import { CodeField } from './CodeField.tsx';
import { SecondStep, WHY_SECOND_STEP } from './CodeSheet.tsx';
import './people.css';

/** Where an admin gets the second step of their sign-in. The API gives nobody the rights of one without it. */
export default function AdminCode() {
  return (
    <Frame title="Second step" back="/admin">
      <div className="narrow stack">
        <Phones />
      </div>
    </Frame>
  );
}

/** `onReady`: at the door of our team, where the dashboard opens only after the code. */
export function Phones({ onReady }: { onReady?: () => unknown }) {
  const { auth, app } = useServices();
  const queries = useQueryClient();
  const isDone = useMe()?.hasSecondFactor === true;
  const counting = useAuthWork();
  const [phones, setPhones] = useState<number>();
  const count = () => counting.run(async () => setPhones(await countFactors(auth)));
  const countFirst = useEffectEvent(count);
  useEffect(() => run(countFirst), []);
  const work = useAuthWork();
  const [factor, setFactor] = useState<NewFactor>();
  useUnsavedChoice(factor !== undefined); // they are in the other app, and the key is here only once
  const start = () => work.run(async () => setFactor(await startFactor(auth, app.appName)));

  if (factor !== undefined) {
    const finish = (code: string) =>
      work.run(async () => {
        await finishFactor(auth, factor.id, code);
        toast('This phone gives you codes now.');
        await loadChanged(queries, ['GET /v1/me']);
        setPhones((phones ?? 0) + 1);
        setFactor(undefined);
      });
    return (
      <>
        <NewPhone factor={factor} />
        <CodeField error={work.error} isBusy={work.isBusy} onCode={finish} />
      </>
    );
  }
  if (phones === undefined) {
    if (counting.error === undefined) return <Loading />;
    const action = { label: 'Try again', onTap: count };
    return <Note kind="bad" text={authText(counting.error)} action={action} />;
  }
  if (phones > 0 && !isDone) {
    return (
      <>
        <p>Type the code from your authenticator app.</p>
        <SecondStep onDone={() => onReady?.()} />
      </>
    );
  }
  const isFirst = phones === 0;
  return (
    <>
      {isFirst ? (
        <p>{WHY_SECOND_STEP}</p>
      ) : (
        <Note kind="good" text="Your authenticator app is set up." />
      )}
      {!isFirst && <p>Keep it on a second phone too, in case you lose this one.</p>}
      {!isFirst && (
        <Button kind="main" {...(onReady ? { onTap: onReady } : { href: '/admin' })}>
          Open the dashboard
        </Button>
      )}
      {work.error && <Note kind="bad" text={authText(work.error)} />}
      <Button kind={isFirst ? 'main' : 'second'} needsConnection isBusy={work.isBusy} onTap={start}>
        {isFirst ? 'Set it up' : 'Add a second phone'}
      </Button>
    </>
  );
}

function NewPhone({ factor: { uri, secret } }: { factor: NewFactor }) {
  const copy = async () => {
    await navigator.clipboard.writeText(secret);
    toast('Copied.');
  };
  return (
    <>
      <p>
        Scan this with your authenticator app. Scan it with a second phone too, if you have one.
      </p>
      <QrCode
        text={uri}
        label="A code for your authenticator app. The key below is the same."
        className="qr"
      />
      <p>Is the app on this phone? Then copy the key into it:</p>
      <p className="key">{secret.match(/.{1,4}/g)?.join(' ')}</p>
      <Button icon="copy" onTap={copy}>
        Copy the key
      </Button>
      <p>Then type the code that the app shows.</p>
    </>
  );
}
