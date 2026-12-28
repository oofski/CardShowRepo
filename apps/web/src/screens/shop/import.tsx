'use client';
import './shop.css';

import { useRef, useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { isUnclear, mayPass } from '../../api/repeat.ts';
import { useSend } from '../../api/use-send.ts';
import { useCopy } from '../../offline/copy.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { WorkingFor } from '../../parts/WorkingFor.tsx';
import { type Shop, usePayments, useShop } from '../../person.tsx';
import { run } from '../../run.ts';
import type { SPORT_NAMES } from '../../text/card-name.ts';
import { useUnsavedChoice } from '../../unsaved.ts';
import { cardsText } from './cards-text.ts';
import { FoundList } from './FoundList.tsx';
import { useIsHere } from '../../here.ts';
import { type FileProblem, type List, readList } from './list-file.ts';
import { ListProblems } from './ListProblems.tsx';

const ROUTE = 'POST /v1/items/import';
/** For thousands of rows on the Wi-Fi of a hall. */
const TIMEOUT_MS = 120_000;

export type Sport = keyof typeof SPORT_NAMES;
interface Looked {
  list: List;
  found: Answer<typeof ROUTE>;
  /** They know that they have added this list before, and want all of it once more. */
  isRepeat: boolean;
}
type Step =
  | { at: 'choose'; list?: List; fileProblem?: FileProblem }
  /** isRefused: the last refusal is about this list, and not about the one before. */
  | ({ at: 'found'; wasLost?: boolean; isRefused?: boolean } & Looked)
  /** It was sent, and nobody knows whether it has arrived. */
  | ({ at: 'lost' } & Looked)
  | { at: 'added'; count: number };

/** Adds many cards from a spreadsheet. The API always looks through it first, and then adds all of it or nothing. */
export default function Import() {
  const shop = useShop();
  return (
    <Frame title="Add a list" back="/sell">
      <div className="narrow stack">
        <WorkingFor />
        {shop && <Steps key={shop.sellerId} shop={shop} />}
      </div>
    </Frame>
  );
}

function Steps({ shop: { sellerId, role } }: { shop: Shop }) {
  const [step, setStep] = useState<Step>({ at: 'choose' });
  /** For the rows that do not say it, until another list begins. */
  const [sport, setSport] = useState<Sport>();
  const copy = useCopy();
  const isHere = useIsHere();
  useUnsavedChoice(step.at === 'found' || step.at === 'lost');
  const look = useSend(ROUTE, { timeoutMs: TIMEOUT_MS });
  const add = useSend(ROUTE, {
    timeoutMs: TIMEOUT_MS,
    refresh: ['GET /v1/seller/bids', 'GET /v1/seller/pnl'],
  });
  const input = (isRepeat: boolean, isTry: boolean, { text }: List, forSport = sport) => ({
    query: {
      sellerId,
      ...(forSport && { sport: forSport }),
      ...(isRepeat && { repeat: 'true' }),
      ...(isTry && { dryRun: 'true' }),
    },
    body: text,
  });

  async function lookAt(list: List, forSport = sport, isRepeat = false): Promise<void> {
    setStep({ at: 'choose', list });
    const { answer, error } = await look.send(input(isRepeat, true, list, forSport));
    if (answer) setStep({ at: 'found', list, found: answer, isRepeat });
    else if (error.code === 'already_imported' && isHere.current && (await isMeantTwice())) {
      await lookAt(list, forSport, true);
    }
  }

  async function choose(file: File) {
    const list = await readList(file);
    if ('problem' in list) setStep({ at: 'choose', fileProblem: list.problem });
    else await lookAt(list);
  }

  function beginAnew() {
    setSport(undefined);
    setStep({ at: 'choose' });
  }

  function finish(count: number) {
    setStep({ at: 'added', count });
    copy.reload();
  }

  async function addAll(looked: Looked): Promise<void> {
    const { answer, error } = await add.send(input(looked.isRepeat, false, looked.list));
    if (answer) finish(answer.imported);
    else if (isUnclear(error)) setStep({ ...looked, at: 'lost' });
    else if (error.code !== 'already_imported') {
      setStep({ ...looked, at: 'found', isRefused: true });
    } else if (isHere.current && (await isMeantTwice()))
      await addAll({ ...looked, isRepeat: true });
    else beginAnew(); // somebody of the team has added it a moment ago
  }

  /** The API knows the lists that it has added, and only looking adds nothing. */
  async function findOut({ list, found }: Looked) {
    const { answer, error } = await look.send(input(false, true, list));
    if (answer) setStep({ at: 'found', list, found: answer, isRepeat: false, wasLost: true });
    else if (error.code === 'already_imported') finish(found.imported);
    // It did not arrive, and by now the catalog says something else about one of its cards.
    else if (!mayPass(error)) setStep({ at: 'choose', list });
  }

  if (step.at === 'added') {
    return (
      <>
        <Note
          kind="good"
          text={`${cardsText(step.count)} added. Buyers do not see ${step.count === 1 ? 'it' : 'them'} until you say so.`}
        />
        <Button kind="main" href="/inventory">
          Open my inventory
        </Button>
        <Button onTap={beginAnew}>Add another list</Button>
      </>
    );
  }
  if (step.at === 'lost') {
    return (
      <>
        <Refused by={add} />
        {step.isRepeat ? (
          <Button kind="main" href="/inventory">
            Open my inventory
          </Button>
        ) : (
          <Button kind="main" isBusy={look.isSending} onTap={() => findOut(step)}>
            See whether it arrived
          </Button>
        )}
        {look.error && isUnclear(look.error) ? (
          <Note kind="bad" text="We could not find out. Try again." />
        ) : (
          <Refused by={look} />
        )}
      </>
    );
  }
  if (step.at === 'found') {
    const { found, list, wasLost, isRefused } = step;
    return (
      <>
        {wasLost && <Note kind="info" text="It did not arrive, so nothing is added yet." />}
        <FoundList found={found} list={list} sport={sport} />
        {(add.isSending || isRefused) && <Refused by={add} onAgain={() => addAll(step)} />}
        <Button kind="main" needsConnection isBusy={add.isSending} onTap={() => addAll(step)}>
          Add {cardsText(found.imported)}
        </Button>
        {!add.isSending && <Button onTap={beginAnew}>Choose another list</Button>}
      </>
    );
  }
  const { list, fileProblem } = step;
  return (
    <>
      <HowTo isOwner={role === 'owner'} />
      {look.isSending && look.goesOnAt === undefined ? (
        <p role="status">We look through your list. A long one takes a while.</p>
      ) : (
        <ListProblems
          by={look}
          fileProblem={fileProblem}
          sport={sport}
          onSport={async (chosen) => {
            setSport(chosen);
            if (list) await lookAt(list, chosen);
          }}
          onAgain={list && (() => lookAt(list))}
        />
      )}
      <ChooseList isBusy={look.isSending} onFile={choose} onText={lookAt} />
    </>
  );
}

const isMeantTwice = () =>
  ask({
    title: 'You have added this list before.',
    text: 'Add everything a second time?',
    yes: 'Add it a second time',
    no: 'No',
    careful: true,
  });

function HowTo({ isOwner }: { isOwner: boolean }) {
  const hasPayments = usePayments();
  return (
    <div className="stack tight">
      <p>
        Each row is one card. The first row names the columns, in any order:{' '}
        <b>Sport, Player, Year, Brand, Set, Card Number, Parallel, Grader, Grade, Cert Number</b>{' '}
        and <b>Price</b>.
      </p>
      <p className="muted">
        You can also have: Insert, Variation, Serial, Autograph, Rookie, Quantity
        {hasPayments && ', Ships'}
        {isOwner && ', Cost'}. For sealed boxes: UPC, Product, Box Type.{' '}
        {isOwner
          ? 'Only you see what a card cost.'
          : 'Leave out what the cards cost. Only the owner can add that.'}
      </p>
    </div>
  );
}

interface ChooseListProps {
  isBusy: boolean;
  onFile: (file: File) => Promise<void>;
  onText: (list: List) => Promise<void>;
}

function ChooseList({ isBusy, onFile, onText }: ChooseListProps) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const open = () => {
    if (input.current === null) return;
    input.current.value = ''; // or the same file, corrected by now, would not count as chosen
    input.current.click();
  };
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        // Excel files too, so that we can say what to do with them. A phone would else only show them in grey.
        accept=".csv,.tsv,.txt,.xlsx,.xls,text/csv,text/plain"
        aria-label="File with your list"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) run(() => onFile(file));
        }}
      />
      <Button kind="main" needsConnection isBusy={isBusy} onTap={open}>
        Choose a file
      </Button>
      <Form onSend={() => onText({ text, isGuessed: false })}>
        <Field
          label="Or paste cells from your sheet"
          hint="With the row that names the columns"
          isLong
          value={text}
          onValue={setText}
        />
        {text.trim() !== '' && (
          <Button kind="second" isSubmit needsConnection isBusy={isBusy}>
            Look through it
          </Button>
        )}
      </Form>
    </>
  );
}
