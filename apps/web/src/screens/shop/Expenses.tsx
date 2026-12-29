'use client';
import { useState } from 'react';

import type { ReadRoute } from '../../api/call.ts';
import { now } from '../../api/clock.ts';
import { problemsOf } from '../../api/refusals.ts';
import type { Expense } from '../../api/schema.ts';
import { useAnswer, useList } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Field, MoneyField, Select } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { money } from '../../text/money.ts';
import { calendarDay, today } from './days.ts';
import { useOwnShop } from './own.ts';

const LIST = 'GET /v1/seller/expenses';
const ABOUT_EXPENSES = [
  LIST,
  'GET /v1/seller/pnl',
  'GET /v1/seller/pnl/shows',
] as const satisfies ReadRoute[];

/** What the shop paid for besides its cards. Every owner can write that down, whatever their plan is. */
export function Expenses() {
  const list = useList(LIST, {});
  const [isAdding, setAdding] = useState(false);
  const expenses = list.data?.flatMap((page) => page.expenses) ?? [];
  return (
    <>
      <Button kind="main" icon="plus" needsConnection onTap={() => setAdding(true)}>
        Add an expense
      </Button>
      <Loaded by={list}>
        {() =>
          expenses.length === 0 ? (
            <Empty text="No expenses yet. Add what you pay for a booth, gas or a hotel." />
          ) : (
            <>
              <ul className="rows">
                {expenses.map((expense) => (
                  <OneExpense key={expense.id} expense={expense} />
                ))}
              </ul>
              <More list={list} />
            </>
          )
        }
      </Loaded>
      <Sheet title="Add an expense" isOpen={isAdding} onClose={() => setAdding(false)}>
        <ExpenseForm onDone={() => setAdding(false)} />
      </Sheet>
    </>
  );
}

function OneExpense({ expense }: { expense: Expense }) {
  const { id: expenseId, note, amountCents, spentOn, show } = expense;
  const remove = useSend('DELETE /v1/seller/expenses/{expenseId}', { refresh: ABOUT_EXPENSES });
  async function takeAway() {
    const isSure = await ask({
      title: `Delete ${money(amountCents)} for ${note}?`,
      yes: 'Delete it',
      no: 'Keep it',
      careful: true,
    });
    if (isSure) await remove.send({ path: { expenseId } });
  }
  return (
    <li className="row">
      <div className="row-main">
        <span className="row-text">
          <span>{note}</span>
          <b>{money(amountCents)}</b>
          <span className="muted">
            {[calendarDay(spentOn), show?.name].filter(Boolean).join(' · ')}
          </span>
          {remove.error?.code !== 'not_found' && <Refused by={remove} />}
        </span>
      </div>
      <Button needsConnection isBusy={remove.isSending} onTap={takeAway}>
        Delete<span className="sr"> {note}</span>
      </Button>
    </li>
  );
}

function ExpenseForm({ onDone }: { onDone: () => void }) {
  const sellerId = useOwnShop()?.sellerId;
  const [note, setNote] = useState('');
  const [cents, setCents] = useState<number | null | undefined>(null);
  const [spentOn, setSpentOn] = useState(() => today(now()));
  const [showId, setShowId] = useState('');
  const [tries, setTries] = useState(0);
  const add = useSend('POST /v1/seller/expenses', { refresh: ABOUT_EXPENSES });
  const problems = problemsOf(add.error);
  const ofShop = { ...(sellerId && { sellerId }) };
  const next = useAnswer('GET /v1/seller/booths', { query: ofShop });
  const past = useAnswer('GET /v1/seller/booths', { query: { ...ofShop, isOver: 'true' } });
  const shows = [...(next.data?.booths ?? []), ...(past.data?.booths ?? [])]
    .filter(({ status }) => status === 'claimed' || status === 'confirmed')
    .map(({ show }) => ({ value: show.id, label: show.name }));

  async function send() {
    setTries(tries + 1);
    if (cents === null || cents === undefined) return;
    const { error } = await add.send({
      body: { clientId: add.clientId, note, amountCents: cents, spentOn, showId: showId || null },
    });
    if (error === undefined) onDone();
  }
  return (
    <Form onSend={send} error={add.error ?? tries}>
      <Field
        label="What for?"
        hint="Such as a booth, gas or a hotel"
        isRequired
        maxLength={200}
        value={note}
        onValue={setNote}
        problem={problems('/note')}
      />
      <MoneyField
        label="How much?"
        isRequired
        cents={cents}
        onCents={setCents}
        problem={problems('/amountCents')}
      />
      <Field
        label="When?"
        type="date"
        isRequired
        value={spentOn}
        onValue={setSpentOn}
        problem={problems('/spentOn')}
      />
      {shows.length > 0 && (
        <Select
          label="For which show?"
          value={showId}
          onValue={setShowId}
          options={[{ value: '', label: 'No show' }, ...shows]}
        />
      )}
      <Refused by={add} onAgain={send} />
      <Button kind="main" isSubmit needsConnection isBusy={add.isSending}>
        Save
      </Button>
    </Form>
  );
}
