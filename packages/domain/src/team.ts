/** Letters, digits and signs that are on every keyboard. Before toLowerCase(), which makes a plain k of the sign for Kelvin. */
const PLAIN = /^[!-~]+$/;

/**
 * Whether an email address belongs to this domain: exactly to it, and to none below it or one that only looks like it.
 * `domain` in small letters.
 */
export function isOfDomain(email: string, domain: string): boolean {
  const [name = '', host = '', ...more] = email.split('@');
  return PLAIN.test(email) && name !== '' && more.length === 0 && host.toLowerCase() === domain;
}
