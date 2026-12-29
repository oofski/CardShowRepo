'use client';
import {
  type ComponentProps,
  createContext,
  type MouseEvent,
  use,
  useMemo,
  useSyncExternalStore,
} from 'react';

/**
 * The addresses of the app. We never ask the web server for a page, so every screen also opens without a connection.
 *
 * Next hears of none of our steps, though it puts itself into history.pushState() and listens to the way back. After the
 * page has loaded again it does not know the steps from before: it asks the web server for a page of its own, and begins
 * the app anew when it has the answer. An open sheet closes then, and what is typed in it is gone.
 */
interface Entry {
  /** The place in the history of this tab. 0 = the page that was opened from outside. */
  place: number;
}

/** How the present page came about. */
let move: 'go' | 'replace' | 'back' = 'go';
/** How far down each page was, by its place. */
const positions = new Map<number, number>();
const listeners = new Set<() => void>();

/** Of the page that is open. See Entry. */
export const place = (): number => (history.state as Partial<Entry> | null)?.place ?? 0;

/** Past Next, which has put its own functions into `history` itself. */
const write = (how: 'pushState' | 'replaceState', entry: Entry, href: string) =>
  History.prototype[how].call(history, entry, '', href);

function tell(how: typeof move): void {
  move = how;
  for (const listener of listeners) listener();
}

/** Opens a screen as a step that the back button undoes. The one that is open, such as its own tab, goes to its top. */
export function go(href: string): void {
  if (href === location.pathname + location.search) {
    scrollTo(0, 0);
    return;
  }
  const entry: Entry = { place: place() + 1 };
  positions.set(place(), scrollY);
  positions.delete(entry.place);
  write('pushState', entry, href);
  tell('go');
}

/** A step for what opens over the page, such as one picture of many. The page below it stays where it is. */
export function goOver(href: string): void {
  const entry: Entry = { place: place() + 1 };
  for (const one of [place(), entry.place]) positions.set(one, scrollY);
  write('pushState', entry, href);
  tell('replace');
}

/** The same without a step, for a filter or an address that has a new id. */
export function replace(href: string): void {
  const entry: Entry = { place: place() };
  write('replaceState', entry, href);
  tell('replace');
}

/**
 * A step on the page that is open, such as the next part of a sheet. The back button undoes it, and `onBack` hears of it.
 * Gives the way to undo it without that button.
 */
export function addStep(onBack: () => void): () => void {
  const own: Entry = { place: place() + 1 };
  write('pushState', own, location.href);
  const listener = () => {
    if (place() >= own.place) return;
    listeners.delete(listener);
    onBack();
  };
  listeners.add(listener);
  return () => {
    if (listeners.delete(listener) && place() === own.place) history.back();
  };
}

/** To the page before, or to this one when somebody came in from outside. */
export function back(fallback: string): void {
  if (place() > 0) history.back();
  else replace(fallback);
}

/** Whether this page was here before and comes back. Then it looks as it did, see useList(). */
export const cameBack = (): boolean => move === 'back';

/** To where the page was when somebody left it, and to the top of a new one. A filter leaves it where it is. */
export function restorePosition(isNewPage: boolean): void {
  if (move === 'back') scrollTo(0, positions.get(place()) ?? 0);
  else if (move === 'go' || isNewPage) scrollTo(0, 0);
}

/** The browser has moved in the history. */
const onPopState = (event: PopStateEvent) => {
  event.stopImmediatePropagation();
  tell('back');
};
/** Before Next, which began to listen first. */
const FIRST = { capture: true };

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    history.scrollRestoration = 'manual';
    addEventListener('popstate', onPopState, FIRST);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) removeEventListener('popstate', onPopState, FIRST);
  };
}

export interface Address {
  path: string;
  query: URLSearchParams;
}

/** What stands in the address bar. The web server does not know it, because it sends the same page for every address. */
export function useAddressBar(): Address {
  const href = useSyncExternalStore(
    subscribe,
    () => location.pathname + location.search,
    () => '',
  );
  return useMemo(() => {
    const [path = '', query] = href.split('?', 2);
    return { path, query: new URLSearchParams(query) };
  }, [href]);
}

export const AddressContext = createContext<Address>({ path: '', query: new URLSearchParams() });

/** The address of the screen that is on the page. It is still there for a moment while the next one is loaded. */
export const useAddress = (): Address => use(AddressContext);

/** A real link, which also opens in a new tab. Only for addresses of the app. */
export function Link({ href, onClick, children, ...rest }: ComponentProps<'a'> & { href: string }) {
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    const isPlain = event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey);
    if (event.defaultPrevented || !isPlain) return;
    event.preventDefault();
    go(href);
  };
  return (
    <a href={href} onClick={open} {...rest}>
      {children}
    </a>
  );
}
