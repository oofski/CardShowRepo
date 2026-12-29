'use client';
import { useState } from 'react';

import { problemsOf } from '../../api/refusals.ts';
import { useAnswer, useList } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { SearchField } from '../../parts/SearchField.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { MOST_LETTERS, peopleText, WaitingPeople } from './PeopleTable.tsx';

const COUNTS = 'GET /v1/admin/waitlist';
const SEARCH = 'POST /v1/admin/waitlist/search';

/** Whoever left their email on the website, and perhaps a phone number. */
export default function Waitlist() {
  const counts = useAnswer(COUNTS, {});
  /** `off`: the email of whom to take off, or nothing when somebody types it. */
  const [open, setOpen] = useState<'file' | { off: string }>();
  const close = () => setOpen(undefined);
  return (
    <Frame title="Waitlist" back="/admin">
      <div className="stack">
        <Loaded by={counts}>
          {({ all, withPhone }) => (
            <div className="waitlist-top">
              <dl className="panel facts">
                {[
                  { label: 'Everybody', count: all },
                  { label: 'With a phone number', count: withPhone },
                ].map(({ label, count }) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{count.toLocaleString('en-US')}</dd>
                  </div>
                ))}
              </dl>
              <div className="two">
                <Button kind="second" isDisabled={all === 0} onTap={() => setOpen('file')}>
                  Download the list
                </Button>
                <Button kind="second" isDisabled={all === 0} onTap={() => setOpen({ off: '' })}>
                  Take somebody off
                </Button>
              </div>
              <Sheet title="The whole list" isOpen={open === 'file'} onClose={close}>
                <TakeFile people={all} />
              </Sheet>
            </div>
          )}
        </Loaded>
        <Everybody onTakeOff={(email) => setOpen({ off: email })} />
        <Sheet title="Take somebody off" isOpen={typeof open === 'object'} onClose={close}>
          <TakeOff whom={typeof open === 'object' ? open.off : ''} />
        </Sheet>
      </div>
    </Frame>
  );
}

function Everybody({ onTakeOff }: { onTakeOff: (email: string) => void }) {
  // Not in the address, because it can be an email or a phone number.
  const [q, setQ] = useState('');
  const list = useList(SEARCH, { body: { q } });
  const people = list.data?.flatMap((page) => page.people) ?? [];
  return (
    <>
      <div className="people-search">
        <SearchField
          label="Search the waitlist"
          placeholder="Email or phone number"
          value={q}
          onSearch={(words) => setQ(words.slice(0, MOST_LETTERS))}
        />
      </div>
      <Loaded by={list}>
        {([page]) => (
          <>
            {q !== '' && (
              <p className="muted" role="status">
                {peopleText(page?.count ?? 0)}
              </p>
            )}
            {people.length === 0 ? (
              <Empty
                text={
                  q === ''
                    ? 'Nobody has joined yet.'
                    : 'Nobody fits. Try a part of the email or the phone number.'
                }
              />
            ) : (
              <>
                <WaitingPeople people={people} onTakeOff={onTakeOff} />
                <More list={list} />
              </>
            )}
          </>
        )}
      </Loaded>
    </>
  );
}

function download(file: File): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000); // a phone can ask first where to put it
}

/** An iPhone downloads nothing for an app on its home screen: https://bugs.webkit.org/show_bug.cgi?id=275288 */
const mustShare = (file: File): boolean =>
  Reflect.get(navigator, 'standalone') === true && navigator.canShare?.({ files: [file] });

function TakeFile({ people }: { people: number }) {
  const take = useSend('POST /v1/admin/waitlist/file');
  /** Waits for a tap of its own: the iPhone only opens its list of apps right after one. */
  const [toShare, setToShare] = useState<File>();
  async function load() {
    const { answer } = await take.send({});
    if (answer === undefined) return;
    const name = `waitlist-${new Date().toISOString().slice(0, 10)}.csv`;
    const file = new File([answer.csv], name, { type: 'text/csv' });
    if (mustShare(file)) setToShare(file);
    else download(file);
  }
  return (
    <div className="stack">
      <p>
        A file for a spreadsheet, with every email address and phone number. We write down who takes
        it. Best on a computer, and delete it when you have used it.
      </p>
      <Refused by={take} onAgain={load} />
      {toShare === undefined ? (
        <Button kind="main" needsConnection isBusy={take.isSending} onTap={load}>
          Download {people.toLocaleString('en-US')} {people === 1 ? 'address' : 'addresses'}
        </Button>
      ) : (
        // They can also close the list of apps again.
        <Button kind="main" onTap={() => navigator.share({ files: [toShare] }).catch(() => {})}>
          Save the file
        </Button>
      )}
    </div>
  );
}

function TakeOff({ whom }: { whom: string }) {
  const [text, setText] = useState(whom);
  const [done, setDone] = useState<{ email: string; wasThere: boolean }>();
  const remove = useSend('POST /v1/admin/waitlist/removal', { refresh: [COUNTS, SEARCH] });
  const email = text.trim();
  async function send() {
    setDone(undefined);
    const { answer } = await remove.send({ body: { email } });
    if (answer === undefined) return;
    setDone({ email, wasThere: answer.wasThere });
    setText('');
  }
  return (
    <Form onSend={send} error={remove.error}>
      <Field
        label="Their whole address"
        hint="Only when they asked from this address"
        inputMode="email"
        autoCapitalize="none"
        value={text}
        onValue={setText}
        problem={problemsOf(remove.error)('/email')}
      />
      <Refused by={remove} onAgain={send} />
      {done && (
        <Note
          kind={done.wasThere ? 'good' : 'info'}
          text={
            // "Not any more" can be this very tap, when its first answer got lost.
            `${done.email} is ${done.wasThere ? 'off the list' : 'not on the list, or not any more'}. ` +
            'Is it in a file that you have downloaded? Take it out there too.'
          }
        />
      )}
      <Button
        kind="main"
        isSubmit
        needsConnection
        isBusy={remove.isSending}
        isDisabled={email === ''}
      >
        Take them off
      </Button>
    </Form>
  );
}
