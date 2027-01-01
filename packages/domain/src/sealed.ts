export const BOX_TYPES = [
  'hobby_box',
  'jumbo_box',
  'blaster',
  'mega_box',
  'hanger',
  'fat_pack',
  'cello_pack',
  'retail_box',
  'tin',
  'pack',
  'case',
  'factory_set',
  'other',
] as const;
export type BoxType = (typeof BOX_TYPES)[number];

/** As collectors say them. */
export const BOX_NAMES: Record<BoxType, string> = {
  hobby_box: 'Hobby box',
  jumbo_box: 'Jumbo box',
  blaster: 'Blaster box',
  mega_box: 'Mega box',
  hanger: 'Hanger box',
  fat_pack: 'Fat pack',
  cello_pack: 'Cello pack',
  retail_box: 'Retail box',
  tin: 'Tin',
  pack: 'Pack',
  case: 'Case',
  factory_set: 'Factory set',
  other: 'Sealed product',
};

/**
 * The barcode of a sealed product as 14 digits, whatever the scanner made of it: a UPC-A code comes as
 * 12 digits, or as 13 with a zero in front, and a case label as (01) and 14. undefined = not a barcode.
 *
 * A small pack can have the short barcode UPC-E, and most scanners give its 8 digits. An EAN-8 has 8 digits
 * too, but on a product it never starts with 0.
 */
export function cleanUpc(text: string, isUpcE = false): string | undefined {
  const digits = text.replaceAll(/[\s-]/g, '').replace(/^(?:\(01\)|\]C101|01)(?=\d{14}$)/, '');
  if (!/^(?:\d{8}|\d{12,14})$/.test(digits) || /^0+$/.test(digits)) return undefined;
  const isShort = isUpcE ? /^[01]\d{7}$/ : /^0\d{7}$/;
  const code = (isShort.test(digits) ? expandUpcE(digits) : digits).padStart(14, '0');
  return hasValidCheckDigit(code) ? code : undefined;
}

/** The last of the six middle digits says where the zeros were left out. */
function expandUpcE(code: string): string {
  const [system, maker, how, check] = [code[0], code.slice(1, 6), Number(code[6]), code[7]];
  const middle =
    how <= 2
      ? `${maker.slice(0, 2)}${how}0000${maker.slice(2)}`
      : how <= 4
        ? `${maker.slice(0, how)}00000${maker.slice(how)}`
        : `${maker}0000${how}`;
  return `${system}${middle}${check}`;
}

/** The last digit makes the weighted sum a multiple of 10 (GS1), so one wrong digit is always noticed. */
function hasValidCheckDigit(code: string): boolean {
  const digits = Array.from(code, Number).toReversed();
  return (
    digits.reduce((sum, digit, index) => sum + digit * (index % 2 === 0 ? 1 : 3), 0) % 10 === 0
  );
}

/** How the code is printed: 12 digits in most of the world of cards. */
export function printedUpc(code: string): string {
  return code.replace(/^0(?:0(?:0000(?=\d{8}$))?)?/, '');
}
