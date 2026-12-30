/**
 * Whose sign it is. The code on it is the address of a shop: https://<our host>/sellers/northside. Undefined for everything
 * else, and then nobody may show, keep, send or open its text: a code can have anything in it.
 *
 * @param hosts ours, and those that we had before, because a sign is printed once
 */
export function handleOnSign(text: string, hosts: readonly string[]): string | undefined {
  if (!URL.canParse(text)) return undefined;
  const { protocol, host, pathname } = new URL(text);
  if (!/^https?:$/.test(protocol) || !hosts.includes(host)) return undefined;
  return /^\/sellers\/([\w-]+)\/?$/.exec(pathname)?.[1]?.toLowerCase();
}
