export const CARRIERS = ['usps', 'ups', 'fedex'] as const;
export type Carrier = (typeof CARRIERS)[number];

/** Pages that anyone can open. Asking the carriers ourselves costs money or is not allowed (D29). */
const PAGES: Record<Carrier, string> = {
  usps: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=',
  ups: 'https://www.ups.com/track?tracknum=',
  fedex: 'https://www.fedex.com/fedextrack/?trknbr=',
};
export const trackingUrl = (carrier: Carrier, number: string): string => PAGES[carrier] + number;

/**
 * A number as someone typed or scanned it, in the one form that we save. The large barcodes of USPS and
 * FedEx also hold the ZIP code of the receiver, and that must not be saved with the number. undefined = this
 * is no number at all.
 */
export function cleanTrackingNumber(carrier: Carrier, typed: string): string | undefined {
  if (typed.includes('/')) return undefined; // the link to its page
  const text = typed
    .trim()
    .replace(/^\]C1/, '') // what some scanners put in front to name the kind of barcode
    .toUpperCase()
    .replaceAll(/[^A-Z0-9]/g, '');
  const number =
    withoutZip(text) ?? (carrier === 'fedex' && /^\d{34}$/.test(text) ? text.slice(-12) : text);
  return /^(?=.*\d)[A-Z0-9]{8,35}$/.test(number) ? number : undefined;
}

/** USPS: 420, the ZIP code with 5 or 9 digits, and the number with 22 or 26. */
function withoutZip(text: string): string | undefined {
  const fits = [/^420\d{9}(9[1-5]\d{20})$/, /^420\d{5}(9[1-5]\d{20}(?:\d{4})?)$/].flatMap(
    (form) => form.exec(text)?.[1] ?? [],
  );
  // Both fit when the last four of the ZIP look like the beginning of a number. The check digit tells.
  return fits.find((number) => !looksWrong('usps', number)) ?? fits[0];
}

/**
 * Whether it is probably a typing mistake. Only a hint for whoever typed it: the carriers add new forms, so
 * nothing is refused because of it.
 */
export function looksWrong(carrier: Carrier, number: string): boolean {
  switch (carrier) {
    case 'usps':
      if (/^[A-Z]{2}\d{9}US$/.test(number)) return !isPostal(number.slice(2, 11));
      return !(/^(?:\d{20}|9[1-5]\d{20}(?:\d{4})?)$/.test(number) && isGs1(number));
    case 'ups':
      return !(/^1Z[A-Z0-9]{15}\d$/.test(number) && isUps(number.slice(2)));
    case 'fedex':
      if (/^\d{12}$/.test(number)) return !isFedexExpress(number);
      return !(/^(?:\d{15}|96\d{20})$/.test(number) && isGs1(number.slice(-15)));
  }
}

const weigh = (digits: readonly number[], weights: readonly number[]) =>
  digits.reduce((sum, digit, index) => sum + digit * (weights[index % weights.length] ?? 0), 0);

/** The last digit makes the weighted sum a multiple of 10. */
const isGs1 = (number: string) => weigh(Array.from(number, Number).toReversed(), [1, 3]) % 10 === 0;

/** Letters count as digits: A is 2, B is 3, and I is 0 again. */
function isUps(number: string): boolean {
  const digits = Array.from(number, (sign) =>
    /\d/.test(sign) ? Number(sign) : (sign.charCodeAt(0) - 63) % 10,
  );
  // The last one counts once: it is the difference to the next multiple of 10.
  return (weigh(digits.slice(0, -1), [1, 2]) + (digits.at(-1) ?? 0)) % 10 === 0;
}

const isFedexExpress = (number: string) =>
  (weigh(Array.from(number.slice(0, -1), Number), [3, 1, 7]) % 11) % 10 === Number(number.at(-1));

/** S10, the form of all post offices. */
function isPostal(number: string): boolean {
  const rest = 11 - (weigh(Array.from(number.slice(0, -1), Number), [8, 6, 4, 2, 3, 5, 9, 7]) % 11);
  return (rest === 10 ? 0 : rest === 11 ? 5 : rest) === Number(number.at(-1));
}
