'use client';
import { useEffect, useRef, useSyncExternalStore } from 'react';

import { now } from '../api/clock.ts';
import { leftText, type Moment } from '../text/times.ts';

function everySecond(listener: () => void): () => void {
  const timer = setInterval(listener, 1_000);
  return () => clearInterval(timer);
}
const never = () => () => {};

/** Whole seconds until then, counted down on the page. `clock`: Date.now for a time that this phone has set itself. */
export function useSecondsLeft(until: Moment | undefined, clock: () => number = Date.now): number {
  const left = () =>
    until === undefined ? 0 : Math.max(0, Math.ceil((new Date(until).getTime() - clock()) / 1_000));
  return useSyncExternalStore(until === undefined ? never : everySecond, left, () => 0);
}

interface TimeLeftProps {
  /** From the API, such as expiresAt. */
  until: string;
  /** Load it again. Only the API says that something is over. */
  onEnd?: () => void;
  /** Inside of a link or a button. The name of these leaves out a timer, and then nobody hears the time. */
  isPlain?: boolean;
}

/** 12 min left, and for the last two minutes 1:45 left */
export function TimeLeft({ until, onEnd, isPlain = false }: TimeLeftProps) {
  const isOver = useSecondsLeft(until, now) === 0;
  const told = useRef<string>(undefined);
  useEffect(() => {
    if (!isOver || told.current === until) return;
    told.current = until; // once, also when the API needs a moment longer
    onEnd?.();
  }, [isOver, until, onEnd]);
  return (
    // A timer is read aloud when somebody comes to it, and not each second.
    <time className="time-left" role={isPlain ? undefined : 'timer'} dateTime={until}>
      {leftText(until, now())} left
    </time>
  );
}
