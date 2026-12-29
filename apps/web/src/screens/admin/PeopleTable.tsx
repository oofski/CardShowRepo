'use client';
import './people-table.css';

import type { ReactNode } from 'react';

import type { Answer } from '../../api/call.ts';
import { Badge } from '../../parts/Badge.tsx';
import { IconButton } from '../../parts/Button.tsx';
import { Link } from '../../router.tsx';
import { dayText } from '../../text/times.ts';
import { phoneText } from '../people/contact.ts';
import { countText } from './numbers.ts';

type Person = Answer<'POST /v1/admin/people/search'>['people'][number];
type Waiting = Answer<'POST /v1/admin/waitlist/search'>['people'][number];

/** The API takes no more in a search. */
export const MOST_LETTERS = 100;
export const peopleText = (count: number): string =>
  `${countText(count)} ${count === 1 ? 'person' : 'people'}`;

/** Nobody has to read this one: the buttons below it say it. */
const OFF = 'Take them off';

interface TableProps {
  label: string;
  kind: 'accounts' | 'waiting' | 'waiting with-off';
  columns: readonly string[];
  children: ReactNode;
}

/** Columns where there is room for them, and one row for each person where there is not. */
function Table({ label, kind, columns, children }: TableProps) {
  return (
    <div className="people-room">
      <table className={`people ${kind}`} aria-label={label}>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column === OFF ? <span className="sr">{column}</span> : column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** Everybody with an account. A tap opens their page. */
export function Accounts({ people }: { people: readonly Person[] }) {
  return (
    <Table
      label="Everybody with an account"
      kind="accounts"
      columns={['Name', 'Email', 'Phone', 'Cards for sale', 'Joined']}
    >
      {people.map(
        ({ handle, displayName, email, phone, status, hasShop, cardsForSale, createdAt }) => (
          <tr key={handle}>
            <th scope="row">
              <Link href={`/admin/people/${handle}`}>{displayName}</Link>{' '}
              {hasShop && <Badge>Shop</Badge>}{' '}
              {status === 'suspended' && <Badge kind="bad">Locked</Badge>}{' '}
              <span className="muted">@{handle}</span>
            </th>
            <td className="people-email">{email}</td>
            <td className="people-phone">{phone && phoneText(phone)}</td>
            <td className="people-cards">
              {hasShop && (
                <>
                  {countText(cardsForSale)}
                  <span className="people-word">
                    {cardsForSale === 1 ? ' card' : ' cards'} for sale
                  </span>
                </>
              )}
            </td>
            <td className="people-when">{dayText(createdAt)}</td>
          </tr>
        ),
      )}
    </Table>
  );
}

/** What the form asked until 1.0.22. */
const saidText = ({ sells, buys, runsShows, place }: Waiting): string =>
  [sells && 'Sells cards', buys && 'Buys cards', runsShows && 'Runs shows', place]
    .filter(Boolean)
    .join(' · ');

interface WaitingProps {
  people: readonly Waiting[];
  /** Without it nobody can be taken off here. */
  onTakeOff?: (email: string) => void;
}

/** Everybody on the waitlist. */
export function WaitingPeople({ people, onTakeOff }: WaitingProps) {
  return (
    <Table
      label="Waitlist"
      kind={onTakeOff ? 'waiting with-off' : 'waiting'}
      columns={['Email', 'Phone', 'Joined', 'Account', ...(onTakeOff ? [OFF] : [])]}
    >
      {people.map((person) => {
        const { email, phone, hasAccount, createdAt } = person;
        const said = saidText(person);
        return (
          <tr key={email}>
            <th scope="row">
              <b>{email}</b>
              {said !== '' && <span className="muted people-said">{said}</span>}
            </th>
            <td className="people-phone">{phone && phoneText(phone)}</td>
            <td className="people-when">{dayText(createdAt)}</td>
            <td className="people-account">{hasAccount && <Badge>Has an account</Badge>}</td>
            {onTakeOff && (
              <td className="people-off">
                <IconButton
                  icon="trash"
                  label={`Take ${email} off the list`}
                  onTap={() => onTakeOff(email)}
                />
              </td>
            )}
          </tr>
        );
      })}
    </Table>
  );
}
