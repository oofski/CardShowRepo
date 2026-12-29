import { z } from 'zod';

export interface TestAccountsOptions {
  /** Of the sign-in, such as https://<project>.supabase.co/auth/v1. */
  authUrl: string;
  secretKey: string;
  timeoutMs?: number;
}

const refusal = z.object({ error_code: z.string() });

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
 */
export async function makeTestAccounts(
  phones: string[],
  { authUrl, secretKey, timeoutMs = 10_000 }: TestAccountsOptions,
): Promise<{ made: number }> {
  const headers: Record<string, string> = {
    apikey: secretKey,
    'content-type': 'application/json',
  };
  // The new keys are no tokens, and Supabase refuses them there.
  if (!secretKey.startsWith('sb_')) headers['authorization'] = `Bearer ${secretKey}`;
  let made = 0;
  for (const phone of phones) {
    const response = await fetch(`${authUrl}/admin/users`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        phone,
        phone_confirm: true,
        email: `tester-${phone}@example.com`,
        email_confirm: true,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body: unknown = await response.json().catch(() => undefined);
    if (response.ok) made += 1;
    else {
      const code = refusal.safeParse(body).data?.error_code;
      if (code !== 'phone_exists' && code !== 'email_exists') {
        // Without the number: whoever knows one and its code can sign in.
        throw new Error(`Supabase Auth answered ${response.status} to a new test account`);
      }
    }
  }
  return { made };
}
