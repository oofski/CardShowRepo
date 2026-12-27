import { isIdentifier, safeMessage, safeType } from '@app/domain';

import type { AppSettings } from './server/settings.ts';

// Tells Sentry that something in the app is broken: one request with a list of facts, and nothing else. Never an address,
// a text, an id or a name. So no package of Sentry, which collects those and is as large as five screens.

interface Surroundings {
  settings: Pick<AppSettings, 'appEnv' | 'release' | 'sentryDsn'>;
  /** The pattern of the address, such as /items/{itemId}. Never the address itself. */
  screen: () => string;
}

/** Each problem once, and never a flood from a phone that fails again and again. */
const MOST_REPORTS = 10;
const sent = new Set<string>();
let around: Surroundings | undefined;

interface Frame {
  filename: string;
  function: string;
  lineno: number;
  colno: number;
  in_app: true;
}

/** Safari and Firefox write name@address:1:2, all others "at name (address:1:2)". */
const FRAME =
  /^(?:\s*at (?:async )?(?:([\w$.]+) \()?|([\w$.]*)@)(https?:\/\/[^\s/]+)(\/[\w./~-]+\.js):(\d+):(\d+)\)?$/;

/** Where in our own files it happened, the innermost first. A line of the message never looks like this. */
export function framesOf(stack: string, origin: string): Frame[] {
  return stack.split('\n').flatMap((line) => {
    const found = FRAME.exec(line);
    if (found === null || found[3] !== origin) return [];
    const [, chrome, safari, , path = '', row, column] = found;
    return {
      filename: origin + path,
      function: chrome ?? safari ?? '?',
      lineno: Number(row),
      colno: Number(column),
      in_app: true,
    };
  });
}

/** Only these: a browser can call itself anything. The later ones also stand in the names of those before them. */
const BROWSERS = 'SamsungBrowser EdgiOS EdgA Edg CriOS FxiOS Firefox Chrome Version'.split(' ');

export function browserOf(userAgent: string): { name: string; version: string } {
  for (const name of BROWSERS) {
    const version = new RegExp(`\\b${name}/(\\d+(?:\\.\\d+)?)`).exec(userAgent)?.[1];
    if (version !== undefined) return { name: name === 'Version' ? 'Safari' : name, version };
  }
  // The app on the home screen of an iPhone names no browser.
  const system = /\bOS (\d+)_(\d+)/.exec(userAgent);
  return system
    ? { name: 'iOS', version: `${system[1]}.${system[2]}` }
    : { name: 'Other', version: '' };
}

/** A refusal is no fault of the app. A 500 is one of ours, and its number finds the line in the log of the API. */
function requestIdOf(error: unknown): string | undefined {
  const requestId: unknown = error instanceof Error ? Reflect.get(error, 'requestId') : undefined;
  return typeof requestId === 'string' && isIdentifier(requestId) ? requestId : undefined;
}
const isExpected = (error: unknown) =>
  error instanceof Error &&
  (['AuthError', 'AbortError', 'TimeoutError'].includes(error.name) ||
    (error.name === 'ApiError' && Reflect.get(error, 'status') !== 500));

/** Does nothing before startReports() and without an address at Sentry. */
export function report(error: unknown): void {
  const dsn = around?.settings.sentryDsn;
  if (around === undefined || dsn === undefined || isExpected(error)) return;
  const { settings, screen } = around;
  const {
    name,
    message,
    stack = '',
  } = error instanceof Error ? error : { name: 'NotAnError', message: '' };
  const frames = framesOf(stack, location.origin);
  const type = safeType(name);
  // What React adds to its number can quote the page.
  const value = /^Minified React error #\d+/.exec(message)?.[0] ?? safeMessage(message);
  const requestId = requestIdOf(error);
  const key = JSON.stringify([type, frames[0], screen()]);
  if (sent.has(key) || sent.size >= MOST_REPORTS) return;
  sent.add(key);

  const event = {
    event_id: crypto.randomUUID().replaceAll('-', ''),
    timestamp: Date.now() / 1_000,
    platform: 'javascript',
    level: 'error',
    environment: settings.appEnv,
    release: settings.release,
    sdk: { settings: { infer_ip: 'never' } },
    tags: { service: 'web', screen: screen(), ...(requestId !== undefined && { requestId }) },
    contexts: { browser: browserOf(navigator.userAgent) },
    exception: {
      values: [{ type, value, stacktrace: { frames: frames.toReversed() } }],
    },
  };
  // One event as an envelope: a line about all of it, a line about the part, the part.
  const body = [{ event_id: event.event_id }, { type: 'event' }, event];
  const { origin, username, pathname } = new URL(dsn);
  const at = pathname.lastIndexOf('/');
  const address = `${origin}${pathname.slice(0, at)}/api/${pathname.slice(at + 1)}/envelope/`;
  fetch(`${address}?sentry_version=7&sentry_key=${username}`, {
    method: 'POST',
    // As a plain text, or the browser asks first whether it may.
    headers: { 'content-type': 'text/plain;charset=UTF-8' },
    body: body.map((line) => JSON.stringify(line)).join('\n'),
    keepalive: true,
  }).catch(() => {}); // no connection, or a blocker
}

/** Reports what nobody has caught. Called once, when the app starts. */
export function startReports(surroundings: Surroundings): void {
  if (around === undefined) {
    addEventListener('error', (event) => report(event.error));
    addEventListener('unhandledrejection', (event) => report(event.reason));
  }
  around = surroundings;
}
