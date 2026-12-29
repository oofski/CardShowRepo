import { businessConfig, type Limit } from '@app/config';
import type { FastifyInstance } from 'fastify';

const EACH: Record<number, string> = { 60: 'a minute', 3_600: 'an hour', 86_400: 'a day' };
/** Such as "20 an hour and 60 a day", for the description of a route. */
export const inWords = (limits: readonly Limit[]): string =>
  limits
    .map(({ max, seconds }) => `${max} ${EACH[seconds] ?? `in ${seconds} seconds`}`)
    .join(' and ');

/** The same as it works, for a limit so small that this counts: see createLimiter(). */
export const refillInWords = (limits: readonly Limit[]): string =>
  limits
    .map(({ max, seconds }) => {
      const hours = Math.round(seconds / max / 3_600);
      return `${max} at once, and then one more about every ${hours} hours`;
    })
    .join(' and ');

/**
 * What every route can answer, and what the app does then. The routes name only their own codes: whoever writes the
 * app has nothing but this document.
 */
export const DESCRIPTION = `Every refusal has the body Error. The code is for the app, the message can be shown \
to the person, and requestId is for our support. The description of a route names its own codes. These can come from \
every route, and those with 401 and 403 only where a sign-in is needed:

- 401 sign_in_required: the access token is missing, too old or wrong. Get a new one from Supabase Auth and send the \
request again, once. When details has the issue signed_out, this person has ended the sign-in with POST /me/sign-out, \
here or on another phone, and no new token helps: forget the sign-in, and let them sign in again. When a new token is \
refused without that, the mistake can be ours, so sign nobody out.
- 403 account_required: they are signed in and have no account yet. Send POST /me.
- 403 account_suspended: they are locked out. Show GET /me/notices, which says why, and let them answer.
- 403 verification_required: they are not on the level that the description of the route names. See \
verificationLevel of GET /me. For 1 they confirm their email address and their phone number with Supabase Auth, and \
the app then sends GET /me with the new access token. For 2 they open a seller account and finish the check of POST \
/seller/onboarding. 3 comes from us.
- 403 second_factor_required: an admin has not typed the code of their second factor in the last \
${businessConfig.moderation.secondFactorHours} hours, also when the access token still says aal2. Ask for the code, \
and send the request again with the new access token.
- 403 forbidden: it is only for admins, for the owner of a seller account, or for whoever works there. Load GET /me \
again, and leave out what they cannot do. The staff of a suspended owner cannot do anything for that seller.
- 400 seller_required: they belong to several sellers. Ask for which one, and send its sellerId.
- 400 invalid_request: details have the path of each wrong field, and what is wrong with it. With 413 the body is too \
large, and with 415 it has the wrong content type.
- 404 not_found: it does not exist, or it is not for this person. We never say which. Load the list again.
- 429 too_many_requests: that was too often, from this person or, without a sign-in, from everyone in the same \
network. Nothing was done. The header retry-after has the seconds until the next one, and the message says it in \
words. Up to a minute, wait, and then send what is left one after the other. It can also be more than an hour, such \
as after many reports in a day: then show the message and let the person send it again later. Never wait that long \
without a word. Whoever signs in has a limit of their own.
- 503 unavailable: a service behind us does not answer, or too many people ask at the same moment. Wait for the \
seconds in the header retry-after, and try again.
- 500 internal_error: a mistake of ours, and we have heard of it. Show that it did not work, with the requestId.

A route that names 409 payments_off needs somebody who pays online, and nobody can at the moment. Load GET \
/settings again: its onlinePayments says what to hide.

An answer without this body, such as 408 or 431, or one from a server in front of us, means the same as 503. The \
status 426 with update_required is kept for later: this version of the app is too old, so load it again.`;

interface Operation {
  requestBody?: {
    required: boolean;
    content: Record<string, { schema: { anyOf?: { type?: string }[] } }>;
  };
}

/**
 * The OpenAPI document as text that changes only when the API does. The type provider emits an input and
 * an output version of every named schema, used or not, so the unused ones are left out.
 */
export async function renderOpenApi(app: FastifyInstance): Promise<string> {
  await app.ready();
  const document = structuredClone(app.swagger()) as {
    paths?: Record<string, Record<string, Operation>>;
    components?: { schemas?: Record<string, unknown> };
  };

  // The generator calls every body required. One that can be null can also be left out.
  const operations = Object.values(document.paths ?? {}).flatMap((path) => Object.values(path));
  for (const { requestBody } of operations) {
    const json = requestBody?.content['application/json'];
    if (requestBody && json?.schema.anyOf?.some(({ type }) => type === 'null')) {
      requestBody.required = false;
    }
  }

  const schemas = document.components?.schemas ?? {};
  const used = new Set<string>();
  const collect = (node: unknown): void => {
    const references = JSON.stringify(node ?? null).matchAll(/"#\/components\/schemas\/([^"]+)"/g);
    for (const [, name] of references) {
      if (name === undefined || used.has(name)) continue;
      used.add(name);
      collect(schemas[name]);
    }
  };
  collect(document.paths);

  if (document.components !== undefined) {
    document.components.schemas = Object.fromEntries(
      [...used].sort().map((name) => [name, schemas[name]]),
    );
  }
  return `${JSON.stringify(document, null, 2)}\n`;
}
