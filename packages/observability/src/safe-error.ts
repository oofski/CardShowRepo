/**
 * What may leave the process about an error, in a log line or an error report.
 *
 * This is an allowlist. Error messages are free text that quotes user data: drizzle appends every bound
 * parameter, Postgres and JSON.parse quote the input. So an error is identified by its type, code, stack
 * and request id, and only fixed engine wordings pass as messages.
 */
const SAFE_MESSAGES = [
  /^Cannot (?:read|set) properties of (?:undefined|null)(?: \((?:reading|setting) '[\w$]+'\))?$/,
  /^[\w$.]+ is not (?:a function|defined|iterable|a constructor)$/,
];

export const REMOVED = '[message removed]';

export function safeMessage(message: string | undefined): string {
  return message !== undefined && SAFE_MESSAGES.some((pattern) => pattern.test(message))
    ? message
    : REMOVED;
}

/** Facts about our code and schema. Never add detail, hint, where, query, params or body. */
const FACT_KEYS = [
  'code',
  'syscall',
  'schema',
  'table',
  'column',
  'constraint',
  'routine',
] as const;

const IDENTIFIER = /^[\w.-]{1,128}$/;

/** An error's name can be free text too, as in new DOMException(message, name). */
export function safeType(name: string | undefined): string {
  return name !== undefined && IDENTIFIER.test(name) ? name : 'Error';
}

export function errorFacts(error: Error): Record<string, string> {
  const facts: Record<string, string> = { type: safeType(error.name) };
  for (const key of FACT_KEYS) {
    const value: unknown = Reflect.get(error, key);
    if (typeof value === 'string' && IDENTIFIER.test(value)) facts[key] = value;
  }
  return facts;
}

const MAX_CAUSES = 5;

/** The error and its causes, outermost first. */
export function errorChain(error: unknown): Error[] {
  const chain: Error[] = [];
  for (let e = error; e instanceof Error && chain.length < MAX_CAUSES; e = e.cause) chain.push(e);
  return chain;
}
