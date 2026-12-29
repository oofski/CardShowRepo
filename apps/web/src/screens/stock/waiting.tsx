'use client';
import type { ReactNode } from 'react';

import { type Entry, needsYou } from '../../offline/entries.ts';
import { useInstall } from '../../offline/install.ts';
import { type Pause, usePauses } from '../../offline/sending.ts';
import { useOthersWait, useReading, useWaiting } from '../../offline/waiting.ts';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loading } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { addressOf } from '../../parts/Refused.tsx';
import { useSecondsLeft } from '../../parts/TimeLeft.tsx';
import { useCollection, useShop } from '../../person.tsx';
import { useServices } from '../../services.tsx';
import { timeText } from '../../text/times.ts';
import { Unreadable } from './Around.tsx';
import { entryText, noteText, problemText } from './entry-text.ts';
import { PhoneFull, useRefused } from './PhoneFull.tsx';
import { Change, Delete } from './Question.tsx';
import './stock.css';
import { Trouble } from './Trouble.tsx';

/** What this phone has not sent yet, and what it has sent today. */
export default function Waiting() {
  const all = useWaiting();
  const reading = useReading();
  const isOthers = useOthersWait();
  const refused = useRefused();
  const [shop, collection] = [useShop(), useCollection()];
  const list = shop === undefined && collection !== undefined ? '/collection' : '/inventory';
  const needy = all.filter(needsYou);
  const waiting = all.filter((entry) => entry.state === 'waiting');
  const sent = all.filter((entry) => entry.state === 'done' && !needsYou(entry));
  return (
    <Frame title="Waiting" back={list}>
      <div className="stack narrow">
        {!needy.some(({ id }) => refused?.has(id)) && <PhoneFull />}
        <Paused waiting={waiting} />
        {isOthers && (
          <Note
            kind="info"
            text="Something of another person waits on this phone. It is sent when they sign in here."
          />
        )}
        {reading === 'not yet' && <Loading shapes="rows" />}
        {reading === 'broken' && <Unreadable />}
        {reading === 'done' && all.length === 0 && (
          <Empty
            text={
              isOthers
                ? 'Nothing of yours waits.'
                : 'Nothing waits. Everything on this phone is sent.'
            }
          />
        )}
        <Section title="Needs you" entries={needy}>
          {(entry) => <Trouble entry={entry} />}
        </Section>
        <Section title="Waiting" entries={waiting}>
          {(entry) => <Unsent entry={entry} />}
        </Section>
        <Section title="Sent today" entries={sent.toReversed()} />
      </div>
    </Frame>
  );
}

const PHOTOS = { waiting: 'Not sent yet', done: 'Sent' };

/** Photos stand together in one line, unless one of them needs somebody: there can be 200. */
function Section({
  title,
  entries,
  children,
}: {
  title: string;
  entries: readonly Entry[];
  children?: (entry: Entry) => ReactNode;
}) {
  if (entries.length === 0) return null;
  const isTogether = (entry: Entry) => entry.kind === 'photo' && !entry.problem && !entry.notes;
  const photos = entries.filter(isTogether);
  const state = photos[0]?.state === 'done' ? 'done' : 'waiting';
  return (
    <section>
      <h2 className="section-name">{title}</h2>
      <ul className="rows">
        {entries
          .filter((entry) => !isTogether(entry))
          .map((entry) => (
            <li key={entry.id} className="entry stack tight">
              <div>
                <h3>{entry.title}</h3>
                <p className="muted">{entryText(entry)}</p>
                {entry.notes?.map((code) => (
                  <p key={code}>{noteText(entry, code)}</p>
                ))}
              </div>
              {children?.(entry)}
            </li>
          ))}
        {photos.length > 0 && (
          <li className="entry">
            <h3>
              {photos.length} {photos.length === 1 ? 'photo' : 'photos'}
            </h3>
            <p className="muted">{PHOTOS[state]}</p>
          </li>
        )}
      </ul>
    </section>
  );
}

function Unsent({ entry }: { entry: Entry }) {
  if (entry.kind === 'photo') return null;
  if (entry.isUnclear) {
    return <p>Perhaps saved already. We ask again by ourselves until we know.</p>;
  }
  return (
    <div className="row-buttons">
      <Change entry={entry} label="Change" />
      <Delete entry={entry} />
    </div>
  );
}

/** Nobody has to know about less. */
const LONG_S = 60;

/** Why nothing goes out, when it is not the connection. */
function Paused({ waiting }: { waiting: readonly Entry[] }) {
  const { small, photos } = usePauses();
  const { auth } = useServices();
  const install = useInstall();
  const pause = [small, photos].find((one): one is Pause => one?.problem !== undefined);
  const isLong = useSecondsLeft(pause?.until) > LONG_S;
  const entry = waiting[0];
  if (entry === undefined) return null;
  const count = `${waiting.length} ${waiting.length === 1 ? 'thing' : 'things'}`;
  if (pause?.problem?.status === 401) {
    return (
      <Note
        kind="warn"
        text={`Sign in again to send ${count}.`}
        // Everything that waits stays, and each page then has the way to sign in.
        action={{ label: 'Sign in again', onTap: () => auth.forget() }}
      />
    );
  }
  if (pause?.problem !== undefined && pause.problem.status < 429) {
    const { text, todo } = problemText(entry, pause.problem);
    const action = todo && { label: todo.label, href: addressOf(todo) };
    return <Note kind="warn" text={text} {...(action && { action })} />;
  }
  if (pause !== undefined && isLong) {
    return (
      <Note
        kind="info"
        text={`That was a lot in a short time. It goes on at ${timeText(pause.until)}.`}
      />
    );
  }
  if (install.state === 'by_hand' && install.phone === 'iphone') {
    return (
      <Note
        kind="warn"
        text="Put the app on your home screen. Safari deletes what waits here when you do not use this page for 7 days."
        action={{ label: 'Show me how', href: '/account' }}
      />
    );
  }
  return null;
}
