'use client';
import './show-now.css';

import { useEffect, useReducer } from 'react';

import { now } from '../../api/clock.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { Icon } from '../../parts/icons.tsx';
import { useSide } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { useChosenShow, useShows } from '../browse/the-show.ts';
import { inLine, nextChange, pickShow, showNow } from './show-now.ts';

/** Whoever is signed in has them with what waits for them, so nobody asks twice. One can have ended since then. */
function usePresentShows() {
  const isIn = useSide() !== undefined;
  const waiting = useAnswer('GET /v1/me/waiting', isIn ? {} : 'skip').data;
  const { shows } = useShows(!isIn);
  const present = (isIn ? (waiting?.shows ?? []) : shows).filter(
    ({ endsAt }) => Date.parse(endsAt) > now(),
  );
  const [first] = present;
  useClock(first && Math.min(...present.map((show) => nextChange(show, now()))));
  return present;
}

/** Draws the part again at this time. On a quiet day nothing else would do it, and "Open until" would stay all night. */
export function useClock(until: number | undefined): void {
  const [drawn, drawAgain] = useReducer((times: number) => times + 1, 0);
  useEffect(() => {
    if (until === undefined) return;
    const timer = setTimeout(drawAgain, Math.max(until - now(), 0));
    return () => clearTimeout(timer);
  }, [until, drawn]); // also when it was a moment too early
}

/** What to say about the show that is on, or about the next one: the same that /shows opens. Undefined when there is none, or nobody knows yet. */
function useShowNow() {
  const [chosen] = useChosenShow();
  const { show, several } = pickShow(usePresentShows(), chosen);
  if (several > 0) {
    return { name: `${several} shows are on`, isOpen: true, text: '', isOn: true };
  }
  if (show === undefined) return undefined;
  const present = showNow(show, now());
  // It can have opened since the API has said so.
  return { name: show.name, isOn: show.isOn || present.isOpen, ...present };
}

/** A dot while it is open, and a ring until then. The words beside it say the same. */
export const Dot = ({ isOpen }: { isOpen: boolean }) => (
  <span className={isOpen ? 'show-dot' : 'show-dot ring'} aria-hidden="true" />
);

/** At its entry in the bar of a phone, only while one is on. */
export function ShowDot() {
  const on = usePresentShows().filter(({ isOn, isCancelled }) => isOn && !isCancelled);
  if (on.length === 0) return null;
  return (
    <>
      <Dot isOpen={on.some((show) => showNow(show, now()).isOpen)} />
      <span className="sr">, one is on</span>
    </>
  );
}

/** At the foot of the menu of a computer. */
export function ShowInMenu() {
  const present = useShowNow();
  if (present === undefined) return null;
  const { name, text, isOpen, isOn } = present;
  return (
    <div className="show-foot">
      <p>
        <Dot isOpen={isOpen} />
        <b>{name}</b>
      </p>
      {text !== '' && <p className="muted">{text}</p>}
      <Link href="/shows">{isOn ? 'See the booths' : 'See who’s coming'}</Link>
    </div>
  );
}

/** One quiet line on Home. A phone has no menu with room for it. */
export function ShowLine() {
  const present = useShowNow();
  if (present === undefined) return null;
  const { name, text, isOpen } = present;
  return (
    <Link className="show-line" href="/shows">
      <Dot isOpen={isOpen} />
      <span>
        <b>{name}</b> <span className="muted">{inLine(text)}</span>
      </span>
      <Icon name="forward" />
    </Link>
  );
}
