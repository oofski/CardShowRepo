'use client';
import './portal.css';

import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useEffectEvent, useState } from 'react';

import { ApiError } from '../../api/call.ts';
import { loadChanged } from '../../api/queries.ts';
import { repeat } from '../../api/repeat.ts';
import { countFactors } from '../../auth/factors.ts';
import {
  finishMicrosoft,
  isArriving,
  type Problem,
  startMicrosoft,
  takeArrival,
} from '../../auth/microsoft.ts';
import { stepFor } from '../../auth/steps.ts';
import { useIsHere } from '../../here.ts';
import { later } from '../../later.ts';
import { leave } from '../../leave.ts';
import { Button } from '../../parts/Button.tsx';
import { Loading } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { type Me, useWho } from '../../person.tsx';
import { Link, replace } from '../../router.tsx';
import { run } from '../../run.ts';
import { useServices } from '../../services.tsx';

const PORTAL = '/portal';
const BY_PHONE = `${stepFor('/sign-in', PORTAL)}&by=phone`;

/** Nothing here says who is on the team, or that an address could be of use. */
const PROBLEMS: Record<Problem, string> = {
  stopped: 'You stopped at Microsoft, so you are not signed in.',
  late: 'That took too long. Start again.',
  not_ours: 'This Microsoft account is not one of ours. Use your work email.',
  no_email:
    'Microsoft gave us no email address for this account. Ask whoever set the account up for you.',
  offline: 'No connection. Try again when you are back online.',
  failed: 'That did not work. Try again.',
};

/**
 * The door for our own team. Whoever is on it goes straight on to the dashboard. The way back from Microsoft ends here
 * too: the sign-in itself makes the app begin anew with this page, and then somebody is there.
 */
export default function Portal() {
  const { auth } = useServices();
  const who = useWho();
  const [isFinishing, setFinishing] = useState(isArriving);
  const [problem, setProblem] = useState<Problem>();
  useEffect(() => {
    const arrival = takeArrival(replace);
    run(async () => {
      if (arrival !== undefined) {
        setProblem('problem' in arrival ? arrival.problem : await finishMicrosoft(auth, arrival));
      }
      setFinishing(false);
    });
  }, [auth]);
  const isNew = who.state === 'no_account';
  useEffect(() => {
    if (isNew) replace(stepFor('/welcome', PORTAL));
  }, [isNew]);

  if (isFinishing || isNew) return <Waiting />;
  if (who.state === 'loading') return <Waiting onAgain={who.reload} />;
  if (who.state === 'unknown') {
    return (
      <Room>
        <Refused by={who.asked} />
      </Room>
    );
  }
  if (who.state === 'account') return <GoOn me={who.me} />;
  return <Door problem={problem} />; // whoever is locked out is sent to our message to them, see admit()
}

/** The page is as quiet as the one of the waitlist: one thing to do, in the middle, and no menu. */
function Room({ title, children }: { title?: string; children: ReactNode }) {
  const { appName } = useServices().app;
  return (
    <div className="portal">
      <header>
        <a className="portal-brand" href="/">
          {/* As <Brand> does it. With that file here, the first page of the app would load more. */}
          <span className={appName === 'Dealt Cards' ? 'logo' : undefined}>{appName}</span>
        </a>
      </header>
      <main>
        <h1 tabIndex={-1}>{title ?? `${appName} team`}</h1>
        {children}
      </main>
    </div>
  );
}

/** Afterwards the app begins anew with this page, see watchPerson(). */
function Stranger() {
  const services = useServices();
  const [isBusy, setBusy] = useState(false);
  const signOut = async () => {
    setBusy(true);
    await leave(services).finally(() => setBusy(false)); // they can also want to stay, when something is not sent yet
  };
  return (
    <Room title="This login is not on the team.">
      <div className="portal-ways">
        <Button kind="main" isBusy={isBusy} onTap={signOut}>
          Sign out and use another one
        </Button>
        <Link className="portal-link" href="/cards">
          Back to the cards
        </Link>
      </div>
    </Room>
  );
}

const Waiting = ({ onAgain }: { onAgain?: () => unknown }) => (
  <Room>
    <div className="portal-wait">
      <Loading shapes="page" {...(onAgain && { onAgain })} />
    </div>
  </Room>
);

function Door({ problem }: { problem: Problem | undefined }) {
  const { app } = useServices();
  const [isLeaving, setLeaving] = useState(false);
  const [isBroken, setBroken] = useState(false);
  useEffect(() => {
    // The back button brings this page back as it was, with the button still busy.
    const wake = () => setLeaving(false);
    addEventListener('pageshow', wake);
    return () => removeEventListener('pageshow', wake);
  }, []);
  const goThere = async () => {
    setLeaving(true);
    setBroken(false);
    try {
      location.assign(await startMicrosoft(app.authUrl));
    } catch {
      setLeaving(false);
      setBroken(true); // the phone has no room for the few letters that it has to keep
    }
  };
  const text = isBroken ? PROBLEMS.failed : problem && PROBLEMS[problem];
  return (
    <Room>
      {text && !isLeaving && <Note kind="bad" text={text} />}
      <div className="portal-ways">
        {app.hasMicrosoft ? (
          <>
            <Button kind="main" needsConnection isBusy={isLeaving} onTap={goThere}>
              Sign in with Microsoft
            </Button>
            <p className="portal-note">Use your work email.</p>
            <Link className="portal-link" href={BY_PHONE}>
              Use a phone number instead
            </Link>
          </>
        ) : (
          <Button kind="main" href={BY_PHONE}>
            Sign in with a phone number
          </Button>
        )}
      </div>
    </Room>
  );
}

/** Each of us needs it once. */
const useAdminCode = later(() => import('../people/admin-code.tsx'));

/** They are on the team once this is done, and the dashboard is not here for them before. */
function SecondStep({ onReady }: { onReady: () => unknown }) {
  const part = useAdminCode();
  if (part === undefined) return <Waiting />;
  return (
    <Room title="Second step">
      <div className="portal-step stack">
        <part.Phones onReady={onReady} />
      </div>
    </Room>
  );
}

const JOIN = 'POST /v1/me/team';

/** Somebody is signed in. The API says whether they are on the team, and lets in whoever has a work email. */
function GoOn({ me }: { me: Me }) {
  const { auth, call } = useServices();
  const queries = useQueryClient();
  const isHere = useIsHere();
  const [place, setPlace] = useState<'stranger' | 'second_step'>();
  const [error, setError] = useState<ApiError>();
  /** Not over useSend(): the first page of the app would have to know the name of one more file. */
  const ask = async () => {
    setError(undefined);
    setPlace(undefined);
    try {
      const { isOnTeam, needsCode } = await (me.isAdmin ? call(JOIN) : repeat(() => call(JOIN)));
      if (isOnTeam) await loadChanged(queries, ['GET /v1/me']);
      // The dashboard asks for the code by itself. Whoever has no app for codes yet sets it up first, and reads there why.
      const phones =
        isOnTeam && needsCode ? await countFactors(auth).catch(() => undefined) : undefined;
      if (!isHere.current) return;
      if (isOnTeam) replace(phones === 0 ? '/admin/code' : '/admin');
      else setPlace(needsCode ? 'second_step' : 'stranger');
    } catch (reason) {
      if (!(reason instanceof ApiError)) throw reason;
      // What this phone knows from before is good enough without a connection. The API checks each thing that they open.
      if (me.isAdmin && reason.status === 0 && isHere.current) replace('/admin');
      else setError(reason);
    }
  };
  const begin = useEffectEvent(() => run(ask));
  useEffect(() => begin(), []);

  if (place === 'stranger') return <Stranger />;
  if (place === 'second_step') return <SecondStep onReady={ask} />;
  if (error === undefined) return <Waiting />;
  return (
    <Room>
      <Refused by={{ route: JOIN, error }} onAgain={ask} />
    </Room>
  );
}
