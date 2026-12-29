/** Words and signs around a number that say nothing. */
const NOISE = /#[.:]?|\b(?:TABLES?|BOOTHS?|NUMBERS?|NOS?|AND)(?![A-Z])\s*[.:-]?|\.$/g;
const TABLE = /^(?:([A-Z]+)-?)?(\d{1,5})$/;
const RANGE = /^([A-Z]*)(\d{1,5})-([A-Z]*)(\d{1,5})$/;
const HALF_TABLE = /^\d{1,5}-?[A-Z]$/;
/** The same words in front of a name: "Booth North 5" is North 5. */
const FRONT = /^(?:(?:#|(?:TABLE|BOOTH|NUMBER|NO)S?(?![A-Z]))[\s.:-]*)+/;
const withoutFront = (text: string) => text.toUpperCase().replace(FRONT, '');

/** Tables next to each other: A12 to A14. A name such as Lobby has no numbers, and is only like itself. */
export interface Tables {
  prefix: string;
  from: number;
  to: number;
}
const named = (name: string): Tables => ({ prefix: `name:${name}`, from: 0, to: 0 });

/**
 * The numbers in a text, or undefined when it has something else too. "Hall 2, 14" is one name then: read
 * as numbers, everyone in hall 2 would seem to be at the same table.
 */
function readNumbers(text: string): { items: string[]; tables: Tables[] } | undefined {
  const items = text
    .toUpperCase()
    .replaceAll(NOISE, ' ')
    .replaceAll(/\s*-\s*/g, '-')
    .split(/[\s,;&+/]+/)
    .filter((item) => item !== '');
  const tables = items.map(readTables).filter((one) => one !== undefined);
  return tables.length === items.length ? { items, tables } : undefined;
}

function readTables(item: string): Tables | undefined {
  const [, prefix = '', number] = TABLE.exec(item) ?? [];
  if (number !== undefined) return { prefix, from: Number(number), to: Number(number) };
  const [, letters = '', first, sameLetters, last] = RANGE.exec(item) ?? [];
  const [from, to] = [Number(first), Number(last)];
  // A12-14 means A12-A14.
  if (from < to && (sameLetters === '' || sameLetters === letters)) {
    return { prefix: letters, from, to };
  }
  return HALF_TABLE.test(item) ? named(item.replace('-', '')) : undefined; // 12-A is 12A
}

/** "Booths #537 #533" and "Tables #537 #533" become "537, 533". Names stay as typed. undefined = it says nothing. */
export function cleanTableNumber(typed: string): string | undefined {
  const text = typed
    .replaceAll(/\p{Cf}/gu, '') // cannot be seen, so nobody would know why 214 is not 214
    .normalize('NFKC')
    .replaceAll(/[\u2010-\u2015\u2212]/g, '-')
    .replaceAll(/\s+/g, ' ')
    .trim();
  const clean = readNumbers(text)?.items.join(', ') ?? text;
  return clean === '' ? undefined : clean;
}

/** Which tables a table number means. */
export function tablesIn(tableNumber: string | null): Tables[] {
  if (tableNumber === null) return [];
  // One seller says "Hall 2, Table 14" and another "Hall 2, Booth 14".
  const name = withoutFront(tableNumber).replaceAll(/\bTABLE(?=S?(?![A-Z]))/g, 'BOOTH');
  return readNumbers(tableNumber)?.tables ?? [named(name)];
}

/** Whether two sellers have a table in common, which can be right: some dealers share one. */
export function tablesClash(a: readonly Tables[], b: readonly Tables[]): boolean {
  return a.some((one) =>
    b.some((other) => one.prefix === other.prefix && one.from <= other.to && other.from <= one.to),
  );
}

const collator = new Intl.Collator('en', { numeric: true });

/** Sorts tables as people read them: 3, 22, 214, A2, A12. Unknown ones come last. */
export function compareTables(a: string | null, b: string | null): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return collator.compare(withoutFront(a), withoutFront(b));
}
