'use client';
import './show-now.css';

import { now } from '../../api/clock.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { Icon } from '../../parts/icons.tsx';
import { useSide } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { useChosenShow, useShows } from '../browse/the-show.ts';
import { inLine, pickShow, showNow } from './show-now.ts';

/** Whoever is signed in has them with what waits for them, so nobody asks twice. */
function usePresentShows() {
  const isIn = useSide() !== undefined;
  const waiting = useAnswer('GET /v1/me/waiting', isIn ? {} : 'skip').data;
  const { shows } = useShows(!isIn);
  return isIn ? (waiting?.shows ?? []) : shows;
}

/** What to say about the show that is on, or about the next one: the same that /shows opens. Undefined when there is none, or nobody knows yet. */
function useShowNow() {
  const [chosen] = useChosenShow();
  const { show, several } = pickShow(usePresentShows(), chosen);
  if (several > 0) {
    return { name: `${several} shows are on`, isOpen: true, text: '', isOn: true };
  }
  if (show === undefined) return undefined;
  return { name: show.name, isOn: show.isOn, ...showNow(show, now()) };
}

/** A dot while it is open, and a ring until then. The words beside it say the same. */
const Dot = ({ isOpen }: { isOpen: boolean }) => (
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
