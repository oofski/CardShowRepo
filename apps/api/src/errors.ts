import { isDatabaseBusy } from '@app/db';
import { calm, type ErrorContext } from '@app/observability';
import { InvalidTokenError, PaymentsOffError, ProviderUnavailableError } from '@app/providers';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  ResponseSerializationError,
} from 'fastify-type-provider-zod';
import { z } from 'zod';

/** The body of every error response. Declare it for each 4xx and 5xx status a route can return. */
export const errorBodySchema = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      requestId: z.string(),
      details: z
        .array(z.object({ path: z.string(), issue: z.string(), known: z.string().optional() }))
        .optional(),
    }),
  })
  .meta({ id: 'Error' });

/** Something wrong with one field of a request. Both are public: never repeat what the caller sent. */
export interface Problem {
  path: string;
  issue: string;
  /** What we have instead, for a question to the person. */
  known?: string;
}

/** An expected failure that the caller should see. The message is public: use fixed text. */
export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details: Problem[] | undefined;

  constructor(
    statusCode: 400 | 401 | 403 | 404 | 409 | 422 | 429,
    code: string,
    message: string,
    details?: Problem[],
  ) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

const inWords = (seconds: number): string => {
  const [count, unit] = seconds < 60 ? [seconds, 'second'] : [Math.ceil(seconds / 60), 'minute'];
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
};

/** The same answer for every limit, except for how long to wait. That is no secret. */
export class TooManyRequestsError extends HttpError {
  readonly seconds: number;

  constructor(seconds: number) {
    super(429, 'too_many_requests', `Too many requests. Try again in ${inWords(seconds)}`);
    this.name = 'TooManyRequestsError';
    this.seconds = seconds;
  }
}

/** Too much runs at the same moment. Nothing was done, and it is nobody's fault, so nobody has to hear of it. */
export class BusyError extends Error {
  constructor() {
    super('Too much at once');
    this.name = 'BusyError';
  }
}

/** So that the app names the grader only when it was the grader, and not our own database. */
export class GraderUnavailableError extends ProviderUnavailableError {}

/** For what the schema of a route cannot say. */
export const badField = (path: string, issue: string) =>
  new HttpError(400, 'invalid_request', 'The request body is not valid', [{ path, issue }]);
export const badQuery = (path: string, issue: string) =>
  new HttpError(400, 'invalid_request', 'The request querystring is not valid', [{ path, issue }]);

/** The same answer for a missing, an expired and a forged token. */
export function signInRequired(details?: Problem[]): HttpError {
  return new HttpError(401, 'sign_in_required', 'Sign in first, or sign in again', details);
}

/** For a good token whose owner has signed out on all phones. Only this one tells the app to forget the sign-in. */
export const signedOut = () => signInRequired([{ path: '/authorization', issue: 'signed_out' }]);

/**
 * The test world is not for this person, or not any more (D73). It never says which. Not a 401: the app takes that for an end
 * of its own sign-in.
 */
export const testingOver = () => new HttpError(403, 'testing_over', 'Testing has ended');

/** For something new. What has begun goes on to its end while payments are off. */
export function paymentsOff(): HttpError {
  return new HttpError(409, 'payments_off', 'Paying online is not possible at the moment');
}

/** Fastify's own request errors that deserve a clearer message than "Request rejected". */
const FASTIFY_MESSAGES: Record<string, string> = {
  FST_ERR_CTP_INVALID_JSON_BODY: 'The request body is not valid JSON',
  FST_ERR_CTP_EMPTY_JSON_BODY: 'The request body is empty',
  FST_ERR_CTP_BODY_TOO_LARGE: 'The request body is too large',
  FST_ERR_CTP_INVALID_MEDIA_TYPE: 'This content type is not supported',
};

/** Held weakly, so nothing has to clean it up. */
const refusals = new WeakMap<object, string>();

/** The code of the answer, when it is a refusal or a failure. For the log. */
export const refusalOf = (reply: object): string | undefined => refusals.get(reply);

export function sendError(
  req: Pick<FastifyRequest, 'id'>,
  reply: FastifyReply,
  status: number,
  error: { code: string; message: string; details?: Problem[] | undefined },
): FastifyReply {
  refusals.set(reply, error.code);
  return reply.code(status).send({ error: { ...error, requestId: req.id } });
}

export type ReportError = (error: unknown, context: ErrorContext) => void;

/** Register before any plugin: a plugin keeps the error handler that existed when it was registered. */
export function handleErrors(app: FastifyInstance, reportError: ReportError): void {
  const report = calm(reportError); // an outage is one problem, not one for each request
  app.setNotFoundHandler((req, reply) =>
    sendError(req, reply, 404, { code: 'not_found', message: 'Not found' }),
  );

  app.setErrorHandler((error: unknown, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      const issues = error.validation;
      // Paths can contain keys that the client chose. Return them to the client, do not log them.
      req.log.info(
        { code: 'invalid_request', issues: issues.map((issue) => issue.keyword) },
        'request rejected',
      );
      return sendError(req, reply, 400, {
        code: 'invalid_request',
        message: `The request ${error.validationContext ?? 'input'} is not valid`,
        details: issues.map((issue) => ({ path: issue.instancePath, issue: issue.keyword })),
      });
    }

    // The client went away while sending its request. Nobody reads this reply.
    if (error instanceof Error && error === req.raw.errored) {
      req.log.info({ code: 'request_aborted' }, 'request rejected');
      return sendError(req, reply, 400, {
        code: 'invalid_request',
        message: 'The request is incomplete',
      });
    }

    if (error instanceof BusyError) {
      return sendError(req, reply.header('retry-after', '2'), 503, {
        code: 'unavailable',
        message: 'Too many people at the same moment. Try again in a moment',
      });
    }

    const rejection = asClientError(error);
    if (rejection !== undefined) {
      const { statusCode, code, message, details } = rejection;
      if (error instanceof TooManyRequestsError) reply.header('retry-after', String(error.seconds));
      if (statusCode === 401) reply.header('www-authenticate', 'Bearer');
      return sendError(req, reply, statusCode, { code, message, details });
    }

    req.log.error({ err: error, ...responseIssues(error) }, 'request failed');
    report(error, {
      requestId: req.id,
      method: req.method,
      route: req.routeOptions.url ?? 'unmatched',
    });
    if (error instanceof GraderUnavailableError) {
      // Without retry-after, because each try is one of the few of a day.
      return sendError(req, reply, 503, {
        code: 'grader_unavailable',
        message: 'The grader does not answer. Try again later',
      });
    }
    if (error instanceof ProviderUnavailableError || isDatabaseBusy(error)) {
      return sendError(req, reply.header('retry-after', '5'), 503, {
        code: 'unavailable',
        message: 'A service that we depend on does not answer. Try again in a moment',
      });
    }
    return sendError(req, reply, 500, {
      code: 'internal_error',
      message: 'Something went wrong on our side',
    });
  });
}

/**
 * Only our own errors and Fastify's count as the client's fault. Provider libraries also put a 4xx
 * statusCode on their errors, and those are failures of ours.
 */
function asClientError(
  error: unknown,
):
  | { statusCode: number; code: string; message: string; details?: Problem[] | undefined }
  | undefined {
  if (error instanceof InvalidTokenError) return signInRequired();
  if (error instanceof PaymentsOffError) return paymentsOff();
  if (error instanceof HttpError) {
    const { statusCode, code, message, details } = error;
    return { statusCode, code, message, details };
  }
  if (!(error instanceof Error)) return undefined;
  const code: unknown = Reflect.get(error, 'code');
  const statusCode: unknown = Reflect.get(error, 'statusCode');
  if (typeof code !== 'string' || !code.startsWith('FST_')) return undefined;
  if (typeof statusCode !== 'number' || statusCode < 400 || statusCode >= 500) return undefined;
  return {
    statusCode,
    code: 'invalid_request',
    message: FASTIFY_MESSAGES[code] ?? 'Request rejected',
  };
}

/** How one of our own responses broke its schema. No paths: the keys of a map can be user data. */
function responseIssues(error: unknown): { issues?: string[] } {
  if (!(error instanceof ResponseSerializationError)) return {};
  return { issues: error.cause.issues.map((issue) => issue.code) };
}
