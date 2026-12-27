import { safeMessage } from '@app/domain';
import {
  type DestinationStream,
  type Logger,
  type LoggerOptions,
  pino,
  stdTimeFunctions,
} from 'pino';

import { errorChain, errorFacts } from './safe-error.ts';

export type { Logger } from 'pino';

export interface CreateLoggerOptions {
  service: string;
  level: string;
  /**
   * Log error messages as they are. They can quote user data, so turn this on only where all data is
   * made up: on a developer's machine and in tests.
   */
  rawErrorMessages: boolean;
}

/**
 * Stack frames only. A stack starts with the message, so a line of the message that looks like a frame
 * must go as well.
 */
function stackFrames(error: Error): string | undefined {
  const frames = error.stack
    ?.split('\n')
    .filter((line) => /^\s+at .*:\d+:\d+\)?$/.test(line) && !error.message.includes(line.trim()));
  return frames === undefined || frames.length === 0 ? undefined : frames.join('\n');
}

function describeError(value: unknown, rawMessages: boolean): unknown {
  const chain = errorChain(value).map((error) => ({
    ...errorFacts(error),
    message: rawMessages ? error.message : safeMessage(error.message),
    stack: stackFrames(error),
  }));
  const [first, ...causes] = chain;
  if (first === undefined)
    return { type: typeof value, message: 'something other than an Error was thrown' };
  return causes.length === 0 ? first : { ...first, causes };
}

/** The parts of a Fastify request that are safe to log. The type is structural: no Fastify here. */
interface LoggableRequest {
  method?: string;
  routeOptions?: { url?: string | undefined };
}

/**
 * JSON logs. Requests and errors go through allowlists, because pino's and Fastify's own serializers
 * write query strings, IP addresses and every property of an error.
 */
export function createLogger(
  options: CreateLoggerOptions,
  destination?: DestinationStream,
): Logger {
  const pinoOptions: LoggerOptions = {
    level: options.level,
    base: { service: options.service },
    timestamp: stdTimeFunctions.isoTime,
    serializers: {
      err: (error: unknown) => describeError(error, options.rawErrorMessages),
      // The route pattern, not the URL: paths and query strings can hold ids, emails and tokens.
      req: (request: LoggableRequest) => ({
        method: request.method,
        route: request.routeOptions?.url ?? 'unmatched',
      }),
      res: (reply: { statusCode?: number }) => ({ statusCode: reply.statusCode }),
    },
    hooks: {
      // log.error(error) and log.error({ err }) make pino copy the raw message into msg, past the
      // serializer. Give those calls a fixed message instead.
      logMethod(args, method) {
        const [first, second] = args as [unknown, unknown];
        const isError = first instanceof Error;
        const hasError = isError || (typeof first === 'object' && first !== null && 'err' in first);
        if (!hasError) return method.apply(this, args);
        const message = typeof second === 'string' ? second : 'error';
        return method.call(this, isError ? { err: first } : first, message);
      },
    },
  };
  // Synchronous: with pino's default, a process whose output nobody reads any more cannot exit.
  return pino(pinoOptions, destination ?? pino.destination({ dest: 1, sync: true }));
}
