'use client';
import { useState } from 'react';

import { ApiError } from '../../api/call.ts';
import { refusalText } from '../../api/refusals.ts';
import { usePhone } from '../../kept.ts';
import { useInstall } from '../../offline/install.ts';
import { usePush } from '../../offline/push.ts';
import { Button } from '../../parts/Button.tsx';
import { Switch } from '../../parts/Choice.tsx';
import { Note } from '../../parts/Note.tsx';
import { toast } from '../../parts/toast.tsx';
import { useMe, useSettings } from '../../person.tsx';
import { run } from '../../run.ts';
import { useServices } from '../../services.tsx';
import { afterNo, type Asked, mayAsk, NEVER } from './asked.ts';
import { HowToInstall } from './HowToInstall.tsx';

/** Turns news on or off, and says why that did not work. */
function useNewsSwitch() {
  const push = usePush();
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  async function change(): Promise<void> {
    if (isBusy || (push.state !== 'on' && push.state !== 'off')) return;
    setBusy(true);
    setProblem(undefined);
    try {
      if (push.state === 'on') await push.turnOff();
      else await push.turnOn();
      if (push.state === 'off' && Notification.permission === 'granted') {
        toast('This phone tells you now.');
      }
    } catch (error) {
      // The browser only says that its own service did not answer.
      const isOurs = error instanceof ApiError;
      setProblem(isOurs ? refusalText(error.route, error).text : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return { push, isBusy, problem, change };
}

/**
 * For the pages about news and about the account. Nothing when the server or this browser has no such news.
 * `isShort`: nothing either when all is well.
 */
export function PhoneNews({ isShort = false }: { isShort?: boolean }) {
  const { push, isBusy, problem, change } = useNewsSwitch();
  const { appName } = useServices().app;
  // Only then the settings of the phone know the app. Before that the browser decides.
  const isInstalled = useInstall().state === 'installed';
  if (push.state === 'missing' || (isShort && push.state === 'on')) return null;
  if (push.state === 'refused') {
    const way = isInstalled
      ? `Switch it on in the settings of the phone: Notifications, ${appName}.`
      : 'Allow notifications for this page in the settings of your browser.';
    return (
      <Note
        kind="info"
        text={`This phone does not tell you about news while the app is closed. ${way}`}
      />
    );
  }
  return (
    <div className="panel stack tight">
      <Switch
        label="News on this phone"
        hint={
          <span role="status">
            {isBusy ? 'One moment, please.' : 'Also while the app is closed'}
          </span>
        }
        isOn={push.state === 'on'}
        onChange={() => run(change)}
      />
      {problem && <Note kind="bad" text={problem} />}
    </div>
  );
}

export interface AskForNewsProps {
  /** What the person has just done. Only then it is clear what the news is good for. */
  after: 'offer' | 'want' | 'item' | 'table' | 'collection';
}

/**
 * Asks whether this phone may tell about news, or how the app gets on the home screen, in the page and never over it.
 * Put it below what somebody has just done. It decides by itself whether there is something to ask: three times at most,
 * with a month in between.
 */
export function AskForNews({ after }: AskForNewsProps) {
  const { push, isBusy, problem, change } = useNewsSwitch();
  const install = useInstall();
  const settings = useSettings();
  const isIn = useMe() !== undefined;
  const [asked, setAsked] = usePhone<Asked>('asked-for-news', NEVER);
  const [isAnswered, setAnswered] = useState(false);
  const [isOpen, setOpen] = useState(false);
  const [now] = useState(Date.now);
  if (!isIn || !settings?.pushKey || isAnswered || !mayAsk(asked, now)) return null;

  let question: { text: string; yes: string; onYes: () => unknown } | undefined;
  if (push.state === 'off') {
    const { boothOfferMinutes } = settings.times;
    const atTheTable = `An offer at the table lasts ${boothOfferMinutes} minutes. Shall this phone tell you of new ones, also while the app is closed?`;
    const text = {
      offer: 'Shall this phone tell you when they answer, also while the app is closed?',
      want: 'Shall this phone tell you when one is for sale, also while the app is closed?',
      item: atTheTable,
      table: atTheTable,
      collection:
        'Shall this phone tell you when somebody makes you an offer, also while the app is closed?',
    }[after];
    question = { text, yes: 'Turn on', onYes: change };
  } else if (push.state === 'missing' && install.state !== 'installed' && isIphone(install)) {
    // Only the app on the home screen can have news there.
    const text =
      'To hear of offers with the phone in your pocket, put the app on your home screen.';
    question = { text, yes: 'Show me how', onYes: () => setOpen(true) };
  } else if (install.state === 'can_ask') {
    const onYes = async () => {
      await install.ask();
      setAnswered(true);
    };
    const text = 'Put the app on your home screen? It opens there without Wi-Fi too.';
    question = { text, yes: 'Install', onYes };
  }
  if (question === undefined) return null;
  return (
    <section className="panel stack" aria-label="News on this phone">
      <p>{question.text}</p>
      {problem && <Note kind="bad" text={problem} />}
      <div className="two">
        <Button kind="second" isBusy={isBusy} onTap={question.onYes}>
          {question.yes}
        </Button>
        <Button onTap={() => setAsked(afterNo(asked, Date.now()))}>Not now</Button>
      </div>
      <HowToInstall isOpen={isOpen} onClose={() => setOpen(false)} />
    </section>
  );
}

const isIphone = (install: ReturnType<typeof useInstall>) =>
  'phone' in install && install.phone === 'iphone';
