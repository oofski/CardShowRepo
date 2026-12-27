'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { countFactors, finishFactor, type NewFactor, startFactor } from '../../auth/factors.ts';
import { AuthError } from '../../auth/session.ts';
import { authText } from '../../auth/texts.ts';
import { Button } from '../../parts/Button.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loading } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { toast } from '../../parts/toast.tsx';
import { useMe } from '../../person.tsx';
import { useServices } from '../../services.tsx';
import { useAuthWork } from './auth-work.ts';
import { CodeField } from './CodeField.tsx';
import { SecondStep } from './CodeSheet.tsx';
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

function Phones() {
  const { auth, app } = useServices();
  const queries = useQueryClient();
  const isDone = useMe()?.hasSecondFactor === true;
  const phones = useQuery({ queryKey: ['factors'], queryFn: () => countFactors(auth) });
  const work = useAuthWork();
  const [factor, setFactor] = useState<NewFactor>();
  const start = () =>
    work.run('start', async () => setFactor(await startFactor(auth, app.appName)));
  const reload = () => queries.invalidateQueries({ queryKey: ['GET /v1/me'] });

  if (factor !== undefined) {
    const finish = async (code: string) => {
      if (!(await work.run('finish', () => finishFactor(auth, factor.id, code)))) return;
      setFactor(undefined);
      toast('This phone gives you codes now.');
      await Promise.all([phones.refetch(), reload()]);
    };
    return (
      <>
        <NewPhone factor={factor} />
        <CodeField error={work.error} isBusy={work.doing !== undefined} onCode={finish} />
      </>
    );
  }
  if (phones.data === undefined) {
    if (phones.error === null) return <Loading onAgain={phones.refetch} />;
    const text = authText(phones.error instanceof AuthError ? phones.error : { code: '' });
    return <Note kind="bad" text={text} action={{ label: 'Try again', onTap: phones.refetch }} />;
  }
  if (phones.data > 0 && !isDone) {
    return (
      <>
        <p>Type the code from your authenticator app.</p>
        <SecondStep onDone={() => {}} />
      </>
    );
  }
  const isFirst = phones.data === 0;
  return (
    <>
      {isFirst ? (
        <p>
          You decide about other people here. So you also type a code from an authenticator app when
          you sign in, such as Google Authenticator or 1Password. Install one first.
        </p>
      ) : (
        <Note kind="good" text="Your authenticator app is set up." />
      )}
      {!isFirst && <p>Keep it on a second phone too, in case you lose this one.</p>}
      {work.error && <Note kind="bad" text={authText(work.error)} />}
      <Button
        kind={isFirst ? 'main' : 'second'}
        needsConnection
        isBusy={work.doing !== undefined}
        onTap={start}
      >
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
      <QrCode text={uri} />
      <p>Is the app on this phone? Then copy the key into it:</p>
      <p className="key">{secret.match(/.{1,4}/g)?.join(' ')}</p>
      <Button icon="copy" onTap={copy}>
        Copy the key
      </Button>
      <p>Then type the code that the app shows.</p>
    </>
  );
}

/** Drawn as one line of squares. Only this page needs the code that makes it. */
function QrCode({ text }: { text: string }) {
  const [rows, setRows] = useState<boolean[][]>([]);
  useEffect(() => {
    let isOver = false;
    import('uqr').then(
      ({ encode }) => {
        if (!isOver) setRows(encode(text, { border: 0 }).data);
      },
      () => {}, // the key below does the same
    );
    return () => {
      isOver = true;
    };
  }, [text]);
  if (rows.length === 0) return null;
  const squares = rows.flatMap((row, y) =>
    row.map((isDark, x) => (isDark ? `M${x} ${y}h1v1h-1z` : '')),
  );
  return (
    <svg
      className="qr"
      viewBox={`0 0 ${rows.length} ${rows.length}`}
      role="img"
      aria-label="A code for your authenticator app. The key below is the same."
    >
      <path d={squares.join('')} />
    </svg>
  );
}
