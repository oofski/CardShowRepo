import { type FastifyReply, type FastifyRequest, LogController } from 'fastify';

import { personOf } from './access.ts';
import { refusalOf } from './errors.ts';

/**
 * One line per request. Fastify's own version writes two, and several of its messages contain the raw
 * URL with the query string. What `req`, `res` and `err` turn into is decided in packages/observability.
 */
export class RequestLog extends LogController {
  constructor() {
    super({ requestIdLogLabel: 'requestId' });
  }

  override incomingRequest(): void {}

  override requestCompleted(
    error: Error | null | undefined,
    req: FastifyRequest,
    res: FastifyReply,
  ): void {
    const code = refusalOf(res);
    // Only of them, so that a person can find who floods us. For everybody else it would be a diary.
    const userId = code === 'too_many_requests' ? personOf(req) : undefined;
    const line = { req, res, code, userId, responseTimeMs: Math.round(res.elapsedTime) };
    if (error) res.log.error({ ...line, err: error }, 'request failed');
    else res.log.info(line, 'request completed');
  }

  /** Only when our own error handler throws, or its reply does not match the route's error schema. */
  override defaultErrorLog(error: Error, req: FastifyRequest, res: FastifyReply): void {
    res.log.error({ req, res, err: error }, 'error handler failed');
  }

  override replyAlreadySent(_error: Error, req: FastifyRequest, res: FastifyReply): void {
    res.log.warn({ req }, 'reply already sent');
  }

  override headersAlreadySent(_error: Error, req: FastifyRequest, res: FastifyReply): void {
    res.log.warn({ req }, 'headers already sent');
  }

  override routeNotFound(): void {}
}
