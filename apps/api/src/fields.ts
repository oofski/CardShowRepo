import { businessConfig } from '@app/config';
import { BOX_TYPES, GRADERS, SPORTS } from '@app/domain';
import { z } from 'zod';

// Control characters, halves of an emoji and characters that turn text around. The database rejects some of
// them, and others make a name look like someone else's.
const PLAIN = /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]*$/u;

/** Capitals are the same id. The database and our own comparisons must see one spelling. */
export const idSchema = z.uuid().toLowerCase();

// Soft hyphens in copied lists, joiners, and the Hangul filler, which is a letter. DI is what a font does not draw.
export const INVISIBLE = /[\p{DI}\p{Cf}\u2800]/gu;
const anyLineSchema = z
  .string()
  .trim()
  .regex(PLAIN)
  .overwrite((text) => text.replaceAll(INVISIBLE, '').trim());

/** One line of text that a person typed. What nobody sees is left out of it. */
export const lineSchema = (maxLength: number) => anyLineSchema.min(1).max(maxLength);

// The same with line breaks and tabs.
const TEXT = /^(?:[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]|[\n\t])*$/u;
// Neither blank nor invisible.
const VISIBLE = /[^\p{DI}\p{Cc}\p{Cf}\p{Z}\u2800]/u;

/** What a person wrote, on one line or several. It is plain text: whoever shows it must not read it as HTML. */
export const textSchema = (maxLength: number) =>
  z
    .string()
    .overwrite((text) => text.replaceAll('\r\n', '\n').trim())
    .max(maxLength)
    .regex(TEXT)
    .regex(VISIBLE);

/** Stored and compared in lower case, as Supabase Auth does. */
export const emailSchema = z.email().max(254).toLowerCase();

/** The handle of an existing account. The database checks the same pattern. */
export const handleSchema = z.string().regex(/^[a-z0-9_]{3,20}$/);

/** A public name that is easy to type and hard to confuse. See isReservedName() too. */
export const newHandleSchema = handleSchema.regex(/[a-z0-9]{2}/);

/** What somebody wants to be called from now on. See isReservedName() too. */
export const newNameSchema = lineSchema(50).regex(/[\p{L}\p{N}]/u);

// Only as a word: the Supporters Club and Staffordshire Cards are no part of us.
const OUR_WORDS =
  /(?<!\p{Script=Latin})(?:admin|administrator|moderator|official|staff|support|help\P{Script=Latin}*desk|verified|stripe|paypal)(?!\p{Script=Latin})/iu;
const CHECK_MARK = /[\u2611\u2705\u2713\u2714\u{1f5f8}\u{1f5f9}]/u;

/**
 * Whether a new name or handle looks as if it was ours or checked by us, or mixes letters that look the same, so that
 * it can pass for the name of someone else. Not a rule of the schema, because people have to know why.
 */
export function isReservedName(name: string): boolean {
  // The second form turns bold and wide letters into normal ones, and a trade mark sign behind a word into two more.
  const forms = (['NFD', 'NFKD'] as const).map((form) =>
    name.normalize(form).replaceAll(/\p{M}/gu, ''),
  );
  // Not the signs № and ™, which would become Latin letters.
  const letters = name.replaceAll(/[\p{S}\p{M}]/gu, '').normalize('NFKD');
  return (
    forms.some((text) => OUR_WORDS.test(text) || CHECK_MARK.test(text)) ||
    (/\p{Script=Latin}/u.test(letters) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(letters))
  );
}

/** One line of text that may be empty. */
export const optionalLineSchema = (maxLength: number) => anyLineSchema.max(maxLength).optional();

/** Whole cents, up to ten million dollars. */
export const centsSchema = z.int().min(0).max(1_000_000_000);

export const cardInputSchema = z.strictObject({
  sport: z.enum(SPORTS),
  brand: lineSchema(40).describe('Topps'),
  year: lineSchema(9).describe('2024, or a season such as 2023-24'),
  setName: lineSchema(80).describe('Chrome'),
  insertName: optionalLineSchema(80).describe('Leave it out for the base set'),
  cardNumber: optionalLineSchema(20).describe('As printed. Leave it out when the card has none'),
  variation: optionalLineSchema(80).describe('Image Variation'),
  parallel: optionalLineSchema(80).describe('Gold Refractor'),
  player: lineSchema(80),
  makerCode: optionalLineSchema(30).describe('The CMP code on the back of a Topps card'),
  isAutograph: z
    .boolean()
    .nullable()
    .optional()
    .describe('Sold by the maker as signed by hand. Not for a printed signature. null = not known'),
  isRookie: z
    .boolean()
    .nullable()
    .optional()
    .describe('The maker marks it as a rookie card. null = not known'),
});

export const sealedProductInputSchema = z.strictObject({
  upc: optionalLineSchema(30).describe('The barcode. Leave it out when the box has none'),
  sport: z.enum(SPORTS),
  brand: lineSchema(40),
  year: lineSchema(9),
  name: lineSchema(80),
  boxType: z.enum(BOX_TYPES),
});

export const slabInputSchema = z.strictObject({
  grader: z.enum(GRADERS),
  certNumber: optionalLineSchema(20),
  grade: optionalLineSchema(40).describe('As on the label'),
});

export const cardSchema = z
  .object({
    id: idSchema,
    sport: z.enum(SPORTS),
    brand: z.string(),
    year: z.string(),
    setName: z.string(),
    insertName: z.string(),
    cardNumber: z.string(),
    variation: z.string(),
    parallel: z.string(),
    player: z.string(),
    makerCode: z.string().nullable(),
    isAutograph: z.boolean().nullable().describe('null = nobody has said'),
    isRookie: z.boolean().nullable().describe('null = nobody has said'),
    source: z.string().describe('"seller" when nobody has checked it'),
  })
  .meta({ id: 'Card' });

export const sealedProductSchema = z
  .object({
    id: idSchema,
    upc: z.string().nullable().describe('14 digits'),
    sport: z.enum(SPORTS),
    brand: z.string(),
    year: z.string(),
    name: z.string(),
    boxType: z.enum(BOX_TYPES),
    source: z.string(),
  })
  .meta({ id: 'SealedProduct' });

export const showDaySchema = z.strictObject({
  date: z.iso.date().describe('2026-03-07'),
  opens: z.iso.time({ precision: -1 }).describe('09:00, when anyone with a ticket gets in'),
  closes: z.iso.time({ precision: -1 }).describe('17:00'),
});

export const showSchema = z
  .object({
    id: idSchema,
    name: z.string(),
    venue: z.string(),
    city: z.string(),
    region: z.string().describe('The state'),
    timeZone: z.string().describe('America/Chicago'),
    website: z.string().nullable().describe('The official page'),
    startsAt: z.date().describe('The first opening'),
    endsAt: z.date().describe('The last closing'),
    days: z
      .array(z.object({ ...showDaySchema.shape, opensAt: z.date(), closesAt: z.date() }))
      .describe('date, opens and closes are on the clock of the show. Show them as they are'),
    isOn: z.boolean().describe('From the first opening to the last closing, nights included'),
    isOver: z.boolean(),
    isCancelled: z.boolean(),
    boothCount: z.int().describe('Only the sellers in this app who said that they are there'),
  })
  .meta({ id: 'Show' });

/** How everyone sees a seller: never with an id. */
export const publicSellerSchema = z
  .object({ handle: z.string(), displayName: z.string() })
  .meta({ id: 'PublicSeller' });

/** A saved card, as the payment provider calls it. Not a trading card. */
export const paymentMethodIdSchema = z.string().regex(/^\w{1,100}$/);

/** In the United States, the only place we ship to (PRD section 8). No message repeats what was typed. */
export const addressSchema = z.strictObject({
  name: lineSchema(100),
  line1: lineSchema(100).describe('Street and number'),
  line2: optionalLineSchema(100).describe('Apartment, suite'),
  city: lineSchema(60),
  region: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/)
    .describe('The state, as TX'),
  postalCode: z
    .string()
    .trim()
    .regex(/^\d{5}(-\d{4})?$/)
    .describe('75201 or 75201-1234'),
});

/** A public booth, for everything that says where an item is. */
export const boothSchema = z.object({
  id: idSchema,
  tableNumber: z.string().nullable().describe('null = not known yet'),
  isConfirmed: z.boolean().describe('false = only the seller says so'),
  show: z.object({
    id: idSchema,
    name: z.string(),
    startsAt: z.date(),
    endsAt: z.date(),
    timeZone: z.string().describe('America/Chicago'),
  }),
});

export const watchersSchema = z
  .int()
  .optional()
  .describe(
    `How many people watch it: "12 people are watching". Only from ${businessConfig.watchers.from} on, and missing below ` +
      'that, and everywhere as long as we have not told people that we count: then say nothing. Without the shop and those ' +
      'who work there, and only people with a confirmed email address and phone. It is counted once a day, at midnight in ' +
      'UTC, so it does not change when somebody follows the item now. An item that becomes another card, or gets another ' +
      'grade, begins anew',
  );
