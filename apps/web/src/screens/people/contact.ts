import type { Contact } from '../../auth/session.ts';

/** What somebody typed, as the sign-in server takes it. undefined: nothing can be sent there. */
export function readContact(kind: ContactKind, typed: string): Contact | undefined {
  if (kind === 'phone') {
    const phone = readPhone(typed);
    return phone === undefined ? undefined : { phone };
  }
  const email = typed.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? { email } : undefined;
}
export type ContactKind = 'email' | 'phone';

/** Without a country it is a number of the United States: (202) 555-0100 */
function readPhone(typed: string): string | undefined {
  const digits = typed.replaceAll(/\D/g, '');
  if (typed.trim().startsWith('+') && !digits.startsWith('1')) {
    return /^[2-9]\d{6,14}$/.test(digits) ? `+${digits}` : undefined;
  }
  const number = digits.replace(/^1/, '');
  return /^[2-9]\d{9}$/.test(number) ? `+1${number}` : undefined;
}

export const kindOf = (to: Contact): ContactKind => ('email' in to ? 'email' : 'phone');
/** As it was typed, to correct it. */
export const typedOf = (to: Contact): string => ('email' in to ? to.email : phoneText(to.phone));

/** 12025550100 -> (202) 555-0100, and +44 1632 960961 stays a line of digits. */
export function phoneText(phone: string): string {
  const digits = phone.replaceAll(/\D/g, '');
  const parts = /^1(\d{3})(\d{3})(\d{4})$/.exec(digits);
  return parts ? `(${parts[1]}) ${parts[2]}-${parts[3]}` : `+${digits}`;
}

/** Enough to know which one it is, and not enough for whoever looks over a shoulder. */
export const hiddenText = (to: Contact): string =>
  'email' in to
    ? to.email.replace(/^(.).*(?=@)/, '$1***')
    : `the phone number that ends in ${to.phone.slice(-4)}`;
