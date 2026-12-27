/**
 * What may leave a process or a phone about an error, in a log line or an error report.
 *
 * This is an allowlist. Error messages are free text that quotes user data: drizzle appends every bound parameter,
 * Postgres and JSON.parse quote the input. So only fixed wordings of the engines pass. They quote code and no values.
 */
const SAFE_MESSAGES = [
  /^Cannot (?:read|set) properties of (?:undefined|null)(?: \((?:reading|setting) '[\w$]+'\))?$/,
  /^[\w$.]+ is not (?:a function|defined|iterable|a constructor)$/,
  // Safari, for the first one
  /^(?:undefined|null) is not an object \(evaluating '[\w$.]+'\)$/,
];

export const REMOVED_MESSAGE = '[message removed]';

export function safeMessage(message: string | undefined): string {
  return message !== undefined && SAFE_MESSAGES.some((pattern) => pattern.test(message))
    ? message
    : REMOVED_MESSAGE;
}

const IDENTIFIER = /^[\w.-]{1,128}$/;

/** A name of our code or of the engine, and no free text. */
export const isIdentifier = (value: string): boolean => IDENTIFIER.test(value);

/** An error's name can be free text too, as in new DOMException(message, name). */
export function safeType(name: string | undefined): string {
  return name !== undefined && isIdentifier(name) ? name : 'Error';
}
