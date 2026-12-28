import { safeMessage, safeType } from '@app/domain';
import * as Sentry from '@sentry/node';
import type {
  ErrorEvent,
  EventHint,
  Exception,
  ExhaustiveDataCollection,
  StackFrame,
} from '@sentry/node';

import { errorChain, errorFacts } from './safe-error.ts';

export interface ErrorReportingOptions {
  dsn: string | undefined;
  service: 'api' | 'worker';
  environment: string;
  release: string | undefined;
}

/** The only context that leaves the process with an error: opaque ids and fixed names. */
export interface ErrorContext {
  requestId?: string;
  method?: string;
  /** The route pattern ("/items/:id"), never the URL. */
  route?: string;
  queue?: string;
  jobId?: string;
}

/**
 * What a person has to look at. Each code of each day is a problem of its own at Sentry. Otherwise the alarm of
 * today joins the one of yesterday, and brings no mail.
 */
const FOR_A_PERSON = new Set([
  'MoneyAlarm',
  'AdminAlarm',
  'BankCaseAlarm',
  'PlanProblem',
  'SaleProblem',
  'PhotoProcessNotLocked',
  'WaitlistFull',
]);

const TAGS = ['service', 'requestId', 'method', 'route', 'queue', 'jobId'] as const;

// A second line of defence behind beforeSend. `satisfies` makes the type check fail when an SDK update
// adds a category, so nobody has to notice it in a changelog.
const COLLECT_NOTHING = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: false, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 5,
} satisfies ExhaustiveDataCollection;

/** Call once, before the service starts. Without a DSN nothing is set up and nothing is sent. */
export function initErrorReporting(options: ErrorReportingOptions): void {
  if (options.dsn === undefined) return; // The SDK would fall back to process.env.SENTRY_DSN.
  Sentry.init({
    dsn: options.dsn,
    environment: options.environment,
    ...(options.release === undefined ? {} : { release: options.release }),
    initialScope: { tags: { service: options.service } },
    // The default integrations send request bodies, IP addresses and console output, and their process
    // handlers print raw errors and keep running after an unhandled rejection. Also no `dedupe`: it
    // would show an outage as a single event.
    defaultIntegrations: false,
    integrations: [Sentry.linkedErrorsIntegration(), Sentry.contextLinesIntegration()],
    enableRuntimeChannelInjection: false,
    dataCollection: COLLECT_NOTHING,
    maxBreadcrumbs: 0,
    spotlight: false,
    includeServerName: false,
    beforeSend: sanitizeEvent, // If this throws, the SDK drops the event.
  });
}

/** Does nothing without a DSN. */
export function reportError(error: unknown, context: ErrorContext = {}): void {
  Sentry.captureException(error, { captureContext: { tags: { ...context } } });
}

/** For an error that is about to end the process. */
export function reportFatalError(error: unknown): void {
  Sentry.captureException(error, {
    mechanism: { handled: false, type: 'process.uncaughtException' },
    captureContext: { level: 'fatal' },
  });
}

/** The last step of a shutdown: waits for queued reports. Nothing can be reported afterwards. */
export async function closeErrorReporting(timeoutMs = 2_000): Promise<void> {
  if (Sentry.isEnabled()) await Sentry.close(timeoutMs);
}

/** Builds a new event from an allowlist, rather than deleting fields from the SDK's event. */
function sanitizeEvent(event: ErrorEvent, hint: EventHint): ErrorEvent {
  const runtime = event.contexts?.['runtime'];
  return {
    type: undefined,
    ...pick(event, ['event_id', 'timestamp', 'platform', 'level', 'environment', 'release']),
    ...fingerprintOf(hint.originalException),
    sdk: { settings: { infer_ip: 'never' } },
    tags: pick(event.tags ?? {}, TAGS),
    contexts: {
      ...(runtime === undefined ? {} : { runtime }),
      error_facts: { chain: errorChain(hint.originalException).map(errorFacts) },
    },
    exception: {
      values: (event.exception?.values ?? []).map((exception) => ({
        ...pick(exception, ['mechanism']),
        type: safeType(exception.type),
        value: safeMessage(exception.value),
        stacktrace: { frames: realFrames(exception).map(cleanFrame) },
      })),
    },
  };
}

function fingerprintOf(error: unknown): { fingerprint?: string[] } {
  if (!(error instanceof Error) || !FOR_A_PERSON.has(error.name)) return {};
  const day = new Date().toISOString().slice(0, 10);
  return { fingerprint: [error.name, errorFacts(error)['code'] ?? '', day] };
}

/**
 * The SDK reads the whole stack, which starts with the message, so a message line such as "at 12 Main St
 * (apt 3)" becomes a frame. Reading the message alone the same way tells which frames came from it.
 */
function realFrames(exception: Exception): StackFrame[] {
  const key = (frame: StackFrame) =>
    JSON.stringify([frame.filename, frame.function, frame.lineno, frame.colno]);
  const fromMessage = new Set(Sentry.defaultStackParser(exception.value ?? '').map(key));
  return (exception.stacktrace?.frames ?? []).filter(
    (frame) =>
      typeof frame.lineno === 'number' &&
      /^(?:\/|node:|file:\/\/|[A-Z]:\\)/.test(frame.filename ?? '') &&
      !fromMessage.has(key(frame)),
  );
}

function cleanFrame(frame: StackFrame): StackFrame {
  return pick(frame, [
    'filename',
    'function',
    'lineno',
    'colno',
    'in_app',
    'pre_context',
    'context_line',
    'post_context',
  ]);
}

function pick<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
  const present = keys.filter((key) => source[key] !== undefined);
  return Object.fromEntries(present.map((key) => [key, source[key]])) as Pick<T, K>;
}
