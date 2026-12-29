import { z } from 'zod';

export interface TestAccountsOptions {
  /** Of the sign-in, such as https://<project>.supabase.co/auth/v1. */
  authUrl: string;
  secretKey: string;
  timeoutMs?: number;
}

const refusal = z.object({ error_code: z.string() });
/** An address and a number that somebody does not have are empty. */
const userList = z.object({
  users: z.array(
    z.object({
      id: z.uuid(),
      phone: z.string().nullish(),
      email: z.string().nullish(),
      email_confirmed_at: z.string().nullish(),
    }),
  ),
});
const PER_PAGE = 200;

/** The numbers in what a person typed, such as "1 202 555 0101, +12025550102". Undefined when one is not a number. */
export function readTestPhones(typed: string): string[] | undefined {
  const phones = typed
    .split(/[,;\n]/)
    .map((one) => one.replaceAll(/[\s()+-]/g, ''))
    .filter((one) => one !== '');
  return phones.every((one) => /^1[2-9]\d{9}$/.test(one)) ? phones : undefined;
}

/**
 * Makes an account for each number, with the number and an address confirmed. So a few people can try everything without
 * a service for mails. The addresses end in example.com, which belongs to nobody. Safe to repeat.
 *
 * Whoever has signed in with such a number before has an account without an address. It gets one too (`repaired`). An
 * address that somebody has confirmed stays.
 */
export async function makeTestAccounts(
  phones: string[],
  { authUrl, secretKey, timeoutMs = 10_000 }: TestAccountsOptions,
): Promise<{ made: number; repaired: number }> {
  const headers: Record<string, string> = {
    apikey: secretKey,
    'content-type': 'application/json',
  };
  // The new keys are no tokens, and Supabase refuses them there.
  if (!secretKey.startsWith('sb_')) headers['authorization'] = `Bearer ${secretKey}`;
  const ask = async (method: 'GET' | 'POST' | 'PUT', path: string, body?: object) => {
    const response = await fetch(`${authUrl}/admin/users${path}`, {
      method,
      headers,
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const answer: unknown = await response.json().catch(() => undefined);
    return { isDone: response.ok, status: response.status, answer };
  };
  // Without the number: whoever knows one and its code can sign in.
  const refused = (status: number, what: string) =>
    new Error(`Supabase Auth answered ${status} to ${what}`);
  const addressFor = (phone: string) => ({
    email: `tester-${phone}@example.com`,
    email_confirm: true,
  });

  let made = 0;
  const known = new Set<string>();
  for (const phone of phones) {
    const account = { phone, phone_confirm: true, ...addressFor(phone) };
    const { isDone, status, answer } = await ask('POST', '', account);
    if (isDone) {
      made += 1;
      continue;
    }
    const code = refusal.safeParse(answer).data?.error_code;
    if (code === 'phone_exists') known.add(phone);
    // With this address it is one of ours.
    else if (code !== 'email_exists') throw refused(status, 'a new test account');
  }

  let repaired = 0;
  // There is no way to ask for a number, so this looks through all accounts.
  for (let page = 1; known.size > 0; page += 1) {
    const { isDone, status, answer } = await ask('GET', `?page=${page}&per_page=${PER_PAGE}`);
    const list = userList.safeParse(answer).data;
    if (!isDone || list === undefined) throw refused(status, 'the question for all accounts');
    if (list.users.length === 0) throw new Error('We did not find the account of a test number');
    for (const { id, phone, email, email_confirmed_at: confirmedAt } of list.users) {
      if (!phone || !known.delete(phone) || (email && confirmedAt)) continue;
      const change = await ask('PUT', `/${id}`, addressFor(phone));
      if (!change.isDone) throw refused(change.status, 'an address for a test account');
      repaired += 1;
    }
  }
  return { made, repaired };
}
