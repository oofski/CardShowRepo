'use client';
import { cleanTableNumber } from '@app/domain';
import { useState } from 'react';

import type { ApiError, ReadRoute } from '../../api/call.ts';
import { problemsOf, refusalText } from '../../api/refusals.ts';
import type { SellerBooth, Show } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { tableText } from '../../text/place.ts';
import { showDay, showDays, showHours } from '../../text/times.ts';
import { useReadNews } from '../browse/use-read-news.ts';

/** What shows where a shop is, and with it where its cards are. */
export const ABOUT_TABLES = [
  'GET /v1/booths/{boothId}',
  'GET /v1/items',
  'GET /v1/listings',
  'GET /v1/listings/{itemId}',
  'GET /v1/seller/booths',
  'GET /v1/shows',
  'GET /v1/shows/{showId}/booths',
] as const satisfies ReadRoute[];

const STATES: Record<SellerBooth['status'], string> = {
  // Also after a show has moved. The API does not say which of the two it is.
  invited:
    'The show invites you. Everyone sees it once you say yes. Did you say yes before? Then the days are new.',
  claimed: 'Everyone sees it. The show has not confirmed it yet.',
  confirmed: 'Confirmed.',
  refused: 'The show has not accepted you. Please ask the show.',
};

export const datesOf = ({ days }: Show): string[] => days.map(({ date }) => date);

/** The days of a show for the text of show_moved, once the app has loaded the new ones. */
export const newDays = (show: Show, seen: readonly string[] | undefined) =>
  seen?.join() === datesOf(show).join() ? {} : { days: showDays(show.days) };

/** Under the field for the number, because it is another number that helps. */
export const tableProblem = (error: ApiError | undefined): string | undefined =>
  error?.code === 'table_taken'
    ? refusalText(error.route, error).text
    : problemsOf(error)('/tableNumber');

/** Whether a table is the one that somebody has typed. The API writes "table #a12" as A12. */
export const isSameTable = (typed: string, tableNumber: string | null): boolean =>
  (cleanTableNumber(typed) ?? null) === tableNumber;

/** Each day with its hours, on the clock of the show. */
export function ShowTimes({ show }: { show: Show }) {
  return (
    <ul>
      {show.days.map((day) => (
        <li key={day.date}>
          {showDay(day.date)}, {showHours(day)}
        </li>
      ))}
    </ul>
  );
}

/** The table of a shop at one show, and what its state allows. */
export function OneTable({ booth }: { booth: SellerBooth }) {
  const { id: boothId, status, tableNumber, show } = booth;
  useReadNews(boothId);
  const [isChanging, setChanging] = useState(false);
  const [seen, setSeen] = useState<string[]>();
  const accept = useSend('POST /v1/booths/{boothId}/accept', { refresh: ABOUT_TABLES });
  const leave = useSend('DELETE /v1/booths/{boothId}', { refresh: ABOUT_TABLES });
  const path = { boothId };

  async function sayYes() {
    const dates = datesOf(show);
    setSeen(dates);
    const { error } = await accept.send({ path, body: { dates } });
    if (error === undefined || error.code === 'already_there') {
      toast('Everyone sees that you are there.');
    }
  }
  async function goAway() {
    const isSure = await ask({
      title: `Leave ${show.name}?`,
      text: 'Your cards do not show there any more.',
      yes: 'Leave the show',
      no: 'Stay',
      careful: true,
    });
    if (isSure) await leave.send({ path });
  }
  const isOpen = !show.isCancelled && status !== 'refused';
  const isGone = leave.error?.code === 'not_found'; // it was the same tap that got no answer
  return (
    <section className="panel stack tight" aria-label={show.name}>
      <h2>{show.name}</h2>
      <p className="muted">
        {show.venue}, {show.city}
      </p>
      <ShowTimes show={show} />
      <p>
        <b>{tableNumber === null ? 'Table not known yet' : tableText(tableNumber)}</b>
      </p>
      <p>{show.isCancelled ? 'This show is cancelled.' : STATES[status]}</p>
      {accept.error?.code !== 'already_there' && (
        <Refused by={accept} values={newDays(show, seen)} onAgain={sayYes} />
      )}
      {accept.error?.code === 'table_taken' && (
        <p>Say no here, and add the show again with another table.</p>
      )}
      {!isGone && <Refused by={leave} />}
      {isOpen && status === 'invited' && (
        <div className="two">
          <Button kind="second" needsConnection isBusy={accept.isSending} onTap={sayYes}>
            I will be there
          </Button>
          <Button needsConnection isBusy={leave.isSending} onTap={() => leave.send({ path })}>
            No
          </Button>
        </div>
      )}
      {isOpen && status !== 'invited' && (
        <div className="two">
          <Button kind="second" needsConnection onTap={() => setChanging(true)}>
            Change table
          </Button>
          <Button needsConnection isBusy={leave.isSending} onTap={goAway}>
            Leave
          </Button>
        </div>
      )}
      <Sheet title="Change the table" isOpen={isChanging} onClose={() => setChanging(false)}>
        <TableForm booth={booth} onDone={() => setChanging(false)} />
      </Sheet>
    </section>
  );
}

function TableForm({ booth, onDone }: { booth: SellerBooth; onDone: () => void }) {
  const [text, setText] = useState(booth.tableNumber ?? '');
  const change = useSend('PATCH /v1/booths/{boothId}', { refresh: ABOUT_TABLES });
  const problem = tableProblem(change.error);
  async function save() {
    const { error } = await change.send({
      path: { boothId: booth.id },
      body: { tableNumber: text.trim() || null },
    });
    if (error === undefined) onDone();
  }
  return (
    <Form onSend={save} error={change.error}>
      <TableField value={text} onValue={setText} problem={problem} />
      {booth.status === 'confirmed' && <p>The show has to confirm the new table again.</p>}
      {problem === undefined && <Refused by={change} onAgain={save} />}
      <Button kind="main" isSubmit needsConnection isBusy={change.isSending}>
        Save
      </Button>
    </Form>
  );
}

interface TableFieldProps {
  value: string;
  onValue: (value: string) => void;
  problem: string | undefined;
}

export function TableField(props: TableFieldProps) {
  return (
    <Field
      label="Table number"
      hint="Such as 214 or 214-216. Leave it empty while you do not know it."
      autoCapitalize="characters"
      maxLength={80}
      {...props}
    />
  );
}
