import { isIdentifier, safeType } from '@app/domain';

/**
 * An error is identified by its type, code, stack and request id. Which messages may pass is in @app/domain, because
 * the app on the phones has the same rule.
 *
 * These are facts about our code and schema. Never add detail, hint, where, query, params or body.
 */
const FACT_KEYS = [
  'code',
  'syscall',
  'schema',
  'table',
  'column',
  'constraint',
  'routine',
] as const;

export function errorFacts(error: Error): Record<string, string> {
  const facts: Record<string, string> = { type: safeType(error.name) };
  for (const key of FACT_KEYS) {
    const value: unknown = Reflect.get(error, key);
    if (typeof value === 'string' && isIdentifier(value)) facts[key] = value;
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
