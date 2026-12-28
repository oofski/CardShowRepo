import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/** What every answer says about itself, refusals and unknown addresses included. */
export function addHeaders(req: FastifyRequest, reply: FastifyReply, appOrigin: string): void {
  reply.headers({
    'x-request-id': req.id,
    'x-content-type-options': 'nosniff',
    'strict-transport-security': 'max-age=31536000',
    vary: 'origin, accept-encoding',
  });
  // The page with the documentation brings its own scripts. Everything else is only data, and a copy of it could show
  // what is private, or an item that was taken down.
  if (!req.routeOptions.url?.startsWith('/documentation')) {
    reply.headers({
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    });
  }
  if (req.headers.origin === appOrigin) {
    reply.headers({
      'access-control-allow-origin': appOrigin,
      // The app counts down with our time, and not with that of the phone.
      'access-control-expose-headers': 'date, retry-after, x-request-id',
    });
  }
}

/** Lets the web app call us from its own address, and no other page. Without cookies, so nothing allows them. */
export function setHeaders(app: FastifyInstance, appOrigin: string): void {
  app.addHook('onRequest', async (req, reply) => {
    addHeaders(req, reply, appOrigin);
    // A browser asks this before it sends a token.
    if (req.method !== 'OPTIONS' || req.headers.origin !== appOrigin) return;
    return reply
      .headers({
        'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE',
        'access-control-allow-headers': 'authorization, content-type',
        'access-control-max-age': '7200', // Chrome remembers it no longer
      })
      .code(204)
      .send();
  });
}
