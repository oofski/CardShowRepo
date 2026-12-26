import type { FastifyInstance } from 'fastify';

/**
 * What every route can answer, and what the app does then. The routes name only their own codes: whoever writes the
 * app has nothing but this document.
 */
export const DESCRIPTION = `Every refusal has the body Error. The code is for the app, the message can be shown \
to the person, and requestId is for our support. The description of a route names its own codes. These can come from \
every route that needs a sign-in:

- 401 sign_in_required: the access token is missing, too old or wrong. Get a new one from Supabase Auth and send \
the request again. When that is refused too, the person has to sign in again.
- 403 account_required: they are signed in and have no account yet. Send POST /me.
- 403 account_suspended: they are locked out. Show GET /me/notices, which says why, and let them answer.
- 403 verification_required: they are not on the level that the description of the route names. See \
verificationLevel of GET /me. For 1 they confirm their email address and their phone number with Supabase Auth, and \
the app then sends GET /me with the new access token. For 2 they open a seller account and finish the check of POST \
/seller/onboarding. 3 comes from us.
- 403 second_factor_required: an admin has signed in without a second factor. Ask for the code, and send the \
request again with the new access token.
- 403 forbidden: it is only for admins, for the owner of a seller account, or for whoever works there. Load GET /me \
again, and leave out what they cannot do. The staff of a suspended owner cannot do anything for that seller.
- 400 seller_required: they belong to several sellers. Ask for which one, and send its sellerId.
- 400 invalid_request: details have the path of each wrong field, and what is wrong with it.
- 404 not_found: it does not exist, or it is not for this person. We never say which. Load the list again.
- 503 unavailable: a service behind us does not answer. Wait for the seconds in the header retry-after, and try \
again.
- 500 internal_error: a mistake of ours, and we have heard of it. Show that it did not work, with the requestId.`;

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
