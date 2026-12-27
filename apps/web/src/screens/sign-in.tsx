'use client';
import { useState } from 'react';

import { AuthError } from '../auth/session.ts';
import { useServices, useSession } from '../services.ts';

export default function SignIn() {
  const { auth, call, queries } = useServices();
  const session = useSession();
  const [step, setStep] = useState<'sign-up' | 'code'>('sign-up');
  const [email, setEmail] = useState('');
  const [note, setNote] = useState('');
  const run = (work: () => Promise<void>) => {
    setNote('');
    work().catch((error: unknown) =>
      setNote(
        error instanceof AuthError ? error.code : error instanceof Error ? error.message : 'failed',
      ),
    );
  };
  if (session !== undefined) {
    return (
      <>
        <h1>Me</h1>
        <p role="status">Signed in</p>
        <form
          action={(data) =>
            run(async () => {
              await call('POST /v1/me', {
                body: {
                  handle: String(data.get('handle')),
                  displayName: String(data.get('handle')),
                  confirmedAge: 18,
                },
              });
              await queries.invalidateQueries();
              setNote('Account made');
            })
          }
        >
          <label>
            Handle <input name="handle" required />
          </label>
          <button>Create account</button>
        </form>
        <button onClick={() => run(() => auth.signOut())}>Sign out</button>
        <p role="alert">{note}</p>
      </>
    );
  }
  return (
    <>
      <h1>Sign up</h1>
      {step === 'sign-up' ? (
        <form
          action={(data) =>
            run(async () => {
              const to = String(data.get('email'));
              await auth.signUp(to, String(data.get('password')));
              setEmail(to);
              setStep('code');
            })
          }
        >
          <label>
            Email <input name="email" type="email" autoComplete="email" required />
          </label>
          <label>
            Password{' '}
            <input
              name="password"
              type="password"
              autoComplete="new-password"
              minLength={10}
              required
            />
          </label>
          <button>Sign up</button>
        </form>
      ) : (
        <form
          action={(data) =>
            run(() => auth.confirm({ type: 'signup', email, token: String(data.get('code')) }))
          }
        >
          <label>
            Code from the email{' '}
            <input
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              required
            />
          </label>
          <button>Confirm</button>
        </form>
      )}
      <p role="alert">{note}</p>
    </>
  );
}
