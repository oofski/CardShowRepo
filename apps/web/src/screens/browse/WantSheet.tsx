'use client';
import { GRADERS, GRADES, type Grader, type WantCopy } from '@app/domain';
import { useState } from 'react';

import type { Answer, Input } from '../../api/call.ts';
import { issueText, problemsOf, refusalText } from '../../api/refusals.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { type CardDraft, CardFields, EMPTY_CARD, toCard } from '../../parts/CardFields.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { CardSearch } from '../../parts/CardSearch.tsx';
import { Choice } from '../../parts/Choice.tsx';
import { MoneyField, Select } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { useIsHere } from '../../here.ts';
import type { Nameable } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';

/** Only wants that were added after these words went online count (D76, `wanted.since` and the first of `wanted.steps`). */
export const WHO_SEES =
  'Nobody sees who looks for a card. We only show how many, from 10 people on.';

type Body = Input<'POST /v1/wants'>['body'];
type Known = NonNullable<Nameable['card']> & { id: string };

/** The copy that somebody looks at: a raw one, or one in a slab. */
export type Looked = 'raw' | { grader: Grader; grade: string | null };

interface WantSheetProps {
  /** Of the catalog or of a listing. Left out when the person has to choose it first. */
  card?: Known;
  /** The form begins with this one. All of it can be changed. */
  like?: Looked | undefined;
  /** What somebody has searched for without finding it. */
  words?: string;
  isOpen: boolean;
  onClose: () => void;
  /** It is on the list, and nobody has one yet. */
  onSaved?: () => void;
}

/** Puts a card on the want list: "Tell me when one is for sale". */
export function WantSheet({ card, like, words, isOpen, onClose, onSaved }: WantSheetProps) {
  const end = () => {
    onSaved?.();
    onClose();
  };
  return (
    <Sheet title="Tell me when one is for sale" isOpen={isOpen} onClose={onClose}>
      <Want {...(card && { first: card })} like={like} {...(words && { words })} onDone={end} />
    </Sheet>
  );
}

interface WantProps {
  first?: Known;
  like: Looked | undefined;
  words?: string;
  onDone: () => void;
}

/** First which card, and then which copies of it. */
function Want({ first, like, words, onDone }: WantProps) {
  const [card, setCard] = useState(first);
  const [isTyped, setTyped] = useState(false);
  if (card === undefined && !isTyped) {
    return (
      <CardSearch
        onPick={setCard}
        onMissing={() => setTyped(true)}
        {...(words !== undefined && { first: words })}
      />
    );
  }
  const other = () => {
    setCard(undefined);
    setTyped(false);
  };
  return (
    <WantForm
      {...(card && { card })}
      {...(first === undefined && { onOther: other })}
      like={like}
      onDone={onDone}
    />
  );
}

const COPIES = [
  { value: 'any', label: 'Any copy' },
  { value: 'raw', label: 'Not graded' },
  { value: 'slab', label: 'In a slab' },
] as const satisfies readonly { value: WantCopy; label: string }[];
const ANY = 'any';

interface WantFormProps {
  /** Left out when the person types it. */
  card?: Known;
  /** Back to the search. */
  onOther?: () => void;
  like: Looked | undefined;
  onDone: () => void;
}

/** What the form begins with. The grade in an address can be one that does not exist. */
function firstOf(like: Looked | undefined) {
  if (like === undefined || like === 'raw')
    return { copy: like ?? ANY, grader: ANY, grade: ANY } as const;
  const grade = GRADES[like.grader].find((one) => one === like.grade);
  return { copy: 'slab', grader: like.grader, grade: grade ?? ANY } as const;
}

function WantForm({ card, onOther, like, onDone }: WantFormProps) {
  const isHere = useIsHere();
  const [draft, setDraft] = useState(EMPTY_CARD);
  const [begin] = useState(() => firstOf(like));
  const [copy, setCopy] = useState<WantCopy>(begin.copy);
  const [grader, setGrader] = useState<Grader | typeof ANY>(begin.grader);
  const [grade, setGrade] = useState<string>(begin.grade);
  const [cents, setCents] = useState<number | null | undefined>(null);
  // Each try leads to what is wrong, also when it is the same as before.
  const [tries, setTries] = useState(0);
  const [saved, setSaved] = useState<Answer<'POST /v1/wants'>>();
  const want = useSend('POST /v1/wants', { refresh: ['GET /v1/wants', 'GET /v1/wants/matches'] });
  const problems = problemsOf(want.error, { grader });
  const problemOf = (name: string) =>
    // The browser asks for the other fields by itself.
    name === 'sport' && tries > 0 && draft.sport === ''
      ? issueText('/card/sport', 'required')
      : problems(`/card/${name}`);

  async function send(cardId = card?.id): Promise<void> {
    setTries(tries + 1);
    const typed = toWanted(draft);
    if (cents === undefined || (cardId === undefined && typed === undefined)) return;
    const { answer, error } = await want.send({
      body: {
        ...(cardId === undefined ? { card: typed } : { cardId }),
        copy,
        ...(copy === 'slab' && grader !== ANY && { grader }),
        ...(copy === 'slab' && grader !== ANY && grade !== ANY && { grade }),
        maxPriceCents: cents,
      },
    });
    if (answer && answer.offered.count > 0) setSaved(answer);
    else if (answer) {
      toast('We tell you when one is for sale.');
      onDone();
    }
    // The number belongs to another player, and only the person knows which of the two is wrong.
    const other = error?.details?.find(({ path }) => path === '/cardId')?.issue;
    if (error?.code !== 'other_player' || other === undefined || !isHere.current) return;
    const isIt = await ask({
      title: refusalText(error.route, error).text,
      yes: 'Yes, that one',
      no: 'No, I look again',
    });
    if (isIt) await send(other);
  }

  if (saved) return <Offered want={saved} />;
  return (
    <Form onSend={() => send()} error={want.error ?? tries}>
      <p className="muted">{WHO_SEES}</p>
      {card ? (
        <ul className="rows">
          <CardRow item={{ card }} end={onOther && <Button onTap={onOther}>Another card</Button>} />
        </ul>
      ) : (
        <CardFields value={draft} onChange={setDraft} problems={problemOf} isForWant />
      )}
      <Choice legend="Which copies?" value={copy} onValue={setCopy} options={COPIES} />
      {copy === 'slab' && (
        <div className="two">
          <Select
            label="Grader"
            value={grader}
            onValue={(next) => {
              setGrader(next);
              setGrade(ANY); // each has grades of its own
            }}
            options={[
              { value: ANY, label: 'Any' },
              ...GRADERS.map((one) => ({ value: one, label: one })),
            ]}
          />
          {grader !== ANY && (
            <Select
              label="Grade"
              value={grade}
              onValue={setGrade}
              options={[
                { value: ANY, label: 'Any' },
                ...GRADES[grader].map((one) => ({ value: one, label: one })),
              ]}
              problem={problems('/grade')}
            />
          )}
        </div>
      )}
      <MoneyField
        label="Up to"
        cents={cents}
        onCents={setCents}
        hint="Empty: any price"
        problem={problems('/maxPriceCents')}
      />
      <Refused by={want} onAgain={() => send()} />
      <Button kind="main" isSubmit isBusy={want.isSending} needsConnection>
        Tell me
      </Button>
    </Form>
  );
}

/** A want list only knows which card it is, and not whether it is signed. */
function toWanted(draft: CardDraft): Body['card'] {
  const { isRookie: _r, isAutograph: _a, makerCode: _m, ...card } = toCard(draft) ?? {};
  return 'player' in card ? card : undefined;
}

/** What fits already is no news later, so it is said now. */
function Offered({ want: { cardId, offered } }: { want: Answer<'POST /v1/wants'> }) {
  const { count, lowestPriceCents } = offered;
  const from = lowestPriceCents === null ? '' : `, from ${money(lowestPriceCents)}`;
  return (
    <>
      {/* Not "for sale": one that is "Coming soon" counts too. */}
      <Note kind="good" text={`It is on your list. We found ${count} already${from}.`} />
      <Button kind="main" href={cardId === null ? '/watching?tab=wants' : `/cards/${cardId}`}>
        Look at {count === 1 ? 'it' : 'them'}
      </Button>
    </>
  );
}
