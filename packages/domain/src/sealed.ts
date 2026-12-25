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

/**
 * The barcode of a sealed product as 14 digits, whatever the scanner made of it: a UPC-A code comes as
 * 12 digits, or as 13 with a zero in front, and a case label as (01) and 14. undefined = not a barcode.
 */
export function cleanUpc(text: string): string | undefined {
  const digits = text.replaceAll(/[\s-]/g, '').replace(/^(?:\(01\)|\]C101|01)(?=\d{14}$)/, '');
  if (!/^(?:\d{8}|\d{12,14})$/.test(digits) || /^0+$/.test(digits)) return undefined;
  const code = digits.padStart(14, '0');
  return hasValidCheckDigit(code) ? code : undefined;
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
