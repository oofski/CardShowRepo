import { headers } from 'next/headers';

/** The number of this page, which proxy.ts has put into its policy. A <style> without it does nothing. */
export const readNonce = async (): Promise<string | undefined> =>
  /'nonce-([^']+)'/.exec((await headers()).get('content-security-policy') ?? '')?.[1];
