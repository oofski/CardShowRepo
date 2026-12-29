'use client';
import { useState } from 'react';

import type { ReadRoute } from '../../api/call.ts';
import { problemsOf } from '../../api/refusals.ts';
import type { ChangeRequest } from '../../api/schema.ts';
import { useList } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Badge } from '../../parts/Badge.tsx';
import { Button } from '../../parts/Button.tsx';
import { Choice } from '../../parts/Choice.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { useMe } from '../../person.tsx';
import { dayText } from '../../text/times.ts';
import { readUnsaved, writeUnsaved } from '../../unsaved.ts';

const LIST = 'GET /v1/admin/changes';
const refresh = [LIST] as const satisfies ReadRoute[];
type Place = ChangeRequest['place'];
/** What somebody types about it: 2,000 letters at most. */
type Wish = Pick<ChangeRequest, 'text' | 'place'>;
const MOST_LETTERS = 2_000;

/** What the owner wants to be different in the app, and how far that is. */
export function Wishes() {
  return (
    <div className="dash-two dash-headed">
      <NewWish />
      <WishList />
    </div>
  );
}

const FORM = 'a new change';
const NOTHING: Wish = { text: '', place: 'both' };
/** As the API keeps it. */
const cleanWish = ({ text, place }: Wish): Wish => ({ text: text.trim(), place });
const isSame = (one: Wish, other: Wish) => one.text === other.text && one.place === other.place;

function NewWish() {
  // What was typed is still there after a look at another page.
  const [wish, setWish] = useState(() => readUnsaved<Wish>(FORM) ?? NOTHING);
  const add = useSend('POST /v1/admin/changes', { refresh });
  const correct = useSend('PATCH /v1/admin/changes/{changeId}', { refresh });
  /** It is on the list already, and the form has other words by now. */
  const [earlier, setEarlier] = useState<ChangeRequest>();
  const sent = earlier === undefined ? add : correct;
  function write(next: Wish) {
    setWish(next);
    writeUnsaved(FORM, next.text === '' ? undefined : next);
  }
  async function send() {
    const wanted = cleanWish(wish);
    // An earlier try can have arrived without an answer. Then the answer to this one has the words of that time.
    const first =
      earlier ?? (await add.send({ body: { clientId: add.clientId, ...wanted } })).answer;
    if (first === undefined) return;
    const saved = isSame(first, wanted) ? first : await sendOther(first, wanted);
    if (saved === undefined) return;
    // Somebody can go on typing while it is on its way. That stays, and the next tap adds it.
    const isDone = isSame(cleanWish(readUnsaved<Wish>(FORM) ?? NOTHING), wanted);
    setEarlier(isDone ? undefined : saved);
    if (isDone) write(NOTHING);
    toast('It is on the list.');
  }
  /** Gives the one that has the words of now. */
  async function sendOther(first: ChangeRequest, wanted: Wish): Promise<ChangeRequest | undefined> {
    // With more words it is still the same wish. Something else is the next one, and must not take its place.
    if (wanted.text.startsWith(first.text)) {
      setEarlier(first);
      const { answer, error } = await correct.send({ path: { changeId: first.id }, body: wanted });
      // Else somebody has begun with it or deleted it.
      if (error?.code !== 'change_not_new' && error?.code !== 'not_found') return answer;
    }
    setEarlier(undefined);
    return (await add.send({ body: { clientId: crypto.randomUUID(), ...wanted } })).answer;
  }
  return (
    <section className="stack tight">
      <h3>What should we change?</h3>
      <div className="panel">
        <Form onSend={send} error={sent.error}>
          <WishFields wish={wish} onWish={write} problems={problemsOf(sent.error)} />
          <Refused by={sent} onAgain={send} />
          <Button
            kind="main"
            isSubmit
            needsConnection
            isBusy={add.isSending || correct.isSending}
            isDisabled={wish.text.trim() === ''}
          >
            Put it on the list
          </Button>
          <p className="muted">We read this list each time we work on the app.</p>
        </Form>
      </div>
    </section>
  );
}

const PLACES: { value: Place; label: string }[] = [
  { value: 'phone', label: 'Phone' },
  { value: 'computer', label: 'Computer' },
  { value: 'both', label: 'Both' },
];

interface WishFieldsProps {
  wish: Wish;
  onWish: (wish: Wish) => void;
  problems: ReturnType<typeof problemsOf>;
}

function WishFields({ wish, onWish, problems }: WishFieldsProps) {
  return (
    <>
      <Field
        label="In your own words"
        hint="One thing at a time is the fastest."
        isLong
        autoCapitalize="sentences"
        maxLength={MOST_LETTERS}
        value={wish.text}
        onValue={(text) => onWish({ ...wish, text })}
        problem={problems('/text')}
      />
      <div className="dash-where">
        <Choice
          legend="Where?"
          value={wish.place}
          onValue={(place) => onWish({ ...wish, place })}
          options={PLACES}
          problem={problems('/place')}
        />
      </div>
    </>
  );
}

function WishList() {
  const list = useList(LIST, {});
  const wishes = list.data?.flatMap(({ changes }) => changes) ?? [];
  return (
    <section className="stack tight">
      <h3>The list</h3>
      <Loaded by={list}>
        {() =>
          wishes.length === 0 ? (
            <p className="panel muted">
              Nothing is on the list yet. Write down the first thing that you want to be different.
            </p>
          ) : (
            <ul className="rows">
              {wishes.map((wish) => (
                <OneWish key={wish.id} wish={wish} />
              ))}
            </ul>
          )
        }
      </Loaded>
      <More list={list} />
    </section>
  );
}

const STATES: Record<
  ChangeRequest['state'],
  { text: string; kind: 'plain' | 'warn' | 'good' | 'grade' }
> = {
  new: { text: 'New', kind: 'grade' },
  doing: { text: 'In work', kind: 'warn' },
  live: { text: 'Live', kind: 'good' },
  later: { text: 'Not now', kind: 'plain' },
};
const WHERE: Record<Place, string> = {
  phone: 'Phone',
  computer: 'Computer',
  both: 'Phone and computer',
};

function OneWish({ wish }: { wish: ChangeRequest }) {
  const { id: changeId, text, place, state, version, answer, createdAt, madeBy } = wish;
  const me = useMe();
  const [isOpen, setOpen] = useState(false);
  const remove = useSend('DELETE /v1/admin/changes/{changeId}', { refresh });
  async function takeAway() {
    const isSure = await ask({
      title: 'Delete it from the list?',
      text,
      yes: 'Delete it',
      no: 'Keep it',
      careful: true,
    });
    if (isSure) await remove.send({ path: { changeId } });
  }
  const said = [
    WHERE[place],
    dayText(createdAt),
    madeBy.handle === me?.handle ? undefined : `by ${madeBy.displayName}`,
  ];
  return (
    <li className="dash-wish stack tight">
      <div className="line start">
        <Badge kind={STATES[state].kind}>{STATES[state].text}</Badge>
        <span className="muted">
          {version !== null && `in version ${version} · `}
          {said.filter(Boolean).join(' · ')}
        </span>
      </div>
      <p className="as-typed">{text}</p>
      {answer !== null && (
        <p className="dash-answer as-typed">
          <b>Our answer: </b>
          {answer}
        </p>
      )}
      {remove.error?.code !== 'not_found' && <Refused by={remove} />}
      {state === 'new' && (
        <div className="line start">
          <Button needsConnection onTap={() => setOpen(true)}>
            Change<span className="sr"> {text.slice(0, 60)}</span>
          </Button>
          <Button needsConnection isBusy={remove.isSending} onTap={takeAway}>
            Delete<span className="sr"> {text.slice(0, 60)}</span>
          </Button>
        </div>
      )}
      <Sheet title="Change it" isOpen={isOpen} onClose={() => setOpen(false)}>
        <EditWish wish={wish} onDone={() => setOpen(false)} />
      </Sheet>
    </li>
  );
}

function EditWish({
  wish: { id, text, place },
  onDone,
}: {
  wish: ChangeRequest;
  onDone: () => void;
}) {
  const [wish, setWish] = useState<Wish>({ text, place });
  const change = useSend('PATCH /v1/admin/changes/{changeId}', { refresh });
  async function send() {
    const { error } = await change.send({ path: { changeId: id }, body: wish });
    if (error !== undefined) return;
    toast('Changed.');
    onDone();
  }
  return (
    <Form onSend={send} error={change.error}>
      <WishFields wish={wish} onWish={setWish} problems={problemsOf(change.error)} />
      <Refused by={change} onAgain={send} />
      <Button
        kind="main"
        isSubmit
        needsConnection
        isBusy={change.isSending}
        isDisabled={wish.text.trim() === ''}
      >
        Save
      </Button>
    </Form>
  );
}
