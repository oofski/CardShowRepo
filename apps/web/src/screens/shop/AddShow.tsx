'use client';
import { useState } from 'react';

import type { Show } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Select } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { toast } from '../../parts/toast.tsx';
import { useServices } from '../../services.tsx';
import { showDays } from '../../text/times.ts';
import { useShows } from '../browse/the-show.ts';
import {
  ABOUT_TABLES,
  datesOf,
  newDays,
  ShowTimes,
  TableField,
  tableProblem,
} from './OneTable.tsx';

interface AddShowProps {
  sellerId: string;
  /** Shows where they are already, or are invited. */
  known: readonly string[];
  onDone: OnDone;
}
/** `typed`: a table for a show that was added already, by somebody of the team or by us when the answer got lost. */
type OnDone = (typed?: TypedTable) => void;
export interface TypedTable {
  showId: string;
  table: string;
}

/** Says that a shop is at a show. Everyone sees it at once. */
export function AddShow({ sellerId, known, onDone }: AddShowProps) {
  const { supportEmail } = useServices().app;
  const { list, shows } = useShows();
  const open = shows.filter(({ id, isCancelled }) => !isCancelled && !known.includes(id));
  return (
    <>
      <Loaded by={list}>
        {() => {
          // A form that begins with one show has it chosen, so it waits until that is really the only one.
          const isReady = open.length > (list.hasMore ? 1 : 0);
          return (
            <>
              {isReady && <AddForm sellerId={sellerId} shows={open} onDone={onDone} />}
              {open.length === 0 && !list.hasMore && <p>There is no other show at the moment.</p>}
              <More list={list} label="Load more shows" isAtOnce />
            </>
          );
        }}
      </Loaded>
      <p className="muted">
        Your show is not here? Write to <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.
      </p>
    </>
  );
}

interface AddFormProps {
  sellerId: string;
  shows: readonly Show[];
  onDone: OnDone;
}

function AddForm({ sellerId, shows, onDone }: AddFormProps) {
  const [showId, setShowId] = useState(shows.length === 1 ? (shows[0]?.id ?? '') : '');
  const [table, setTable] = useState('');
  const [seen, setSeen] = useState<string[]>();
  const add = useSend('POST /v1/shows/{showId}/booths', { refresh: ABOUT_TABLES });
  const show = shows.find(({ id }) => id === showId);
  const problem = tableProblem(add.error);

  async function send() {
    if (show === undefined) return;
    const dates = datesOf(show);
    setSeen(dates);
    const { error } = await add.send({
      path: { showId },
      body: { sellerId, dates, tableNumber: table.trim() || null },
    });
    if (error !== undefined && error.code !== 'already_there') return;
    toast('Everyone sees that you are there.');
    onDone(error && table.trim() !== '' ? { showId, table } : undefined);
  }
  return (
    <Form onSend={send} error={add.error}>
      <Select
        label="Show"
        empty="Choose a show"
        value={showId}
        onValue={setShowId}
        options={shows.map(({ id, name, days }) => ({
          value: id,
          label: `${name}, ${showDays(days)}`,
        }))}
      />
      <TableField value={table} onValue={setTable} problem={problem} />
      {show && (
        <div>
          <p className="muted">
            {show.venue}, {show.city}
          </p>
          <ShowTimes show={show} />
        </div>
      )}
      {problem === undefined && (
        <Refused by={add} values={show ? newDays(show, seen) : {}} onAgain={send} />
      )}
      <Button
        kind="main"
        isSubmit
        needsConnection
        isBusy={add.isSending}
        isDisabled={show === undefined}
      >
        I will be there
      </Button>
    </Form>
  );
}
