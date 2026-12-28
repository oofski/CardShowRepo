'use client';
import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react';

import { useNeed } from '../api/needs.ts';
import { Link } from '../router.tsx';
import { run } from '../run.ts';
import { Icon, type IconName } from './icons.tsx';

function subscribe(listener: () => void): () => void {
  addEventListener('online', listener);
  addEventListener('offline', listener);
  return () => {
    removeEventListener('online', listener);
    removeEventListener('offline', listener);
  };
}

/** Only what the phone is sure of. In a full hall it thinks that it has a connection, and then an answer has to tell. */
export const useIsOffline = (): boolean =>
  useSyncExternalStore(
    subscribe,
    () => !navigator.onLine,
    () => false,
  );

/** After this time a word is better than something that turns. */
export const LONG_MS = 8_000;
/** True for every wait: the Wi-Fi of a hall, a pause that the API has asked for, or the question of a bank. */
const TAKES_LONG = 'This takes longer than usual.';

function useIsLong(isBusy: boolean): boolean {
  const [isLong, setLong] = useState(false);
  // While the app asks somebody for a code, it does not wait for the Wi-Fi. The time begins anew after that.
  const need = useNeed();
  useEffect(() => {
    if (!isBusy) return;
    const timer = setTimeout(() => setLong(true), LONG_MS);
    return () => {
      clearTimeout(timer);
      setLong(false);
    };
  }, [isBusy, need]);
  return isLong;
}

interface ButtonProps {
  /** main: the one thing to do here. second: next to it. quiet: everything else. */
  kind?: 'main' | 'second' | 'quiet';
  icon?: IconName;
  /** While it is sent. It keeps its place, and taps do nothing. */
  isBusy?: boolean;
  isDisabled?: boolean;
  /** Grey without a connection, and says why. */
  needsConnection?: boolean;
  /** Can take its time. Show that with isBusy. */
  onTap?: () => unknown;
  /** Then it is a link to a screen of the app. */
  href?: string;
  /** Sends the form that it stands in, or the one with this id when it stands in the bar below. */
  isSubmit?: boolean | string;
  children: ReactNode;
}

export function Button({
  kind = 'quiet',
  icon,
  isBusy = false,
  isDisabled = false,
  needsConnection = false,
  onTap,
  href,
  isSubmit = false,
  children,
}: ButtonProps) {
  const isOffline = useIsOffline() && needsConnection;
  const isLong = useIsLong(isBusy);
  const inside = (
    <>
      {icon && <Icon name={icon} />}
      <span>
        {children}
        {isOffline && <small>Needs a connection</small>}
        {isLong && <small>{TAKES_LONG}</small>}
      </span>
    </>
  );
  if (href !== undefined) {
    return (
      <Link className={`button ${kind}`} href={href}>
        {inside}
      </Link>
    );
  }
  return (
    <>
      <button
        type={isSubmit === false ? 'button' : 'submit'}
        form={typeof isSubmit === 'string' ? isSubmit : undefined}
        className={`button ${kind}`}
        disabled={isDisabled || isOffline}
        // Not "disabled", or the button would lose the focus while it works.
        aria-disabled={isBusy}
        aria-busy={isBusy}
        onClick={(event) => {
          if (isBusy) event.preventDefault();
          else if (onTap) run(onTap);
        }}
      >
        {inside}
      </button>
      {/* What changes inside of a button is not read aloud. */}
      {isLong && (
        <span className="sr" role="status">
          {TAKES_LONG}
        </span>
      )}
    </>
  );
}

interface IconButtonProps {
  icon: IconName;
  /** Says what it does, because nobody else does. */
  label: string;
  onTap?: () => unknown;
  href?: string;
  /** A small red number. "100+" is fine. */
  count?: string | number | undefined;
  /** For something that is on or off, such as a heart. */
  isOn?: boolean;
}

/** A round button with only a drawing, for the top of a page and next to a main button. */
export function IconButton({ icon, label, onTap, href, count, isOn }: IconButtonProps) {
  const inside = (
    <>
      <Icon name={icon} />
      {count !== undefined && (
        <span className="count" aria-hidden="true">
          {count}
        </span>
      )}
    </>
  );
  if (href !== undefined) {
    return (
      <Link className="icon-button" href={href} aria-label={label}>
        {inside}
      </Link>
    );
  }
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={label}
      aria-pressed={isOn}
      onClick={onTap && (() => run(onTap))}
    >
      {inside}
    </button>
  );
}
