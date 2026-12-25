import { cleanSerial, cleanYear } from './cards.ts';
import { foldText, numberWord, plainWord, slabWords, WORD, yearWord } from './search-words.ts';
import { cleanGrade, type Grader, GRADERS } from './slabs.ts';

/**
 * One thing that a listing must have. Each text is a word, or a few words with spaces between them that
 * belong together. One of the texts is enough, because many words have more than one meaning.
 */
export interface Need {
  anyOf: string[];
  /** Enough too, but these listings come later. */
  later?: string[];
  /** The last word may be unfinished: a word that begins like this is enough too, and comes later. */
  start?: string;
  /** What was typed, when it is a normal word and not a number or a short name. */
  word?: string;
  /** The words that took the place of a typing mistake, to show them: see correctSearch(). */
  correctedTo?: string[];
}

export interface Search {
  needs: Need[];
  /** What a listing must not have. A name in two parts gives two needs, and only both together count. */
  not: Need[][];
}

/** Postgres refuses a word of more than 2,046 bytes. */
const MOST_LETTERS = 300;
/**
 * Every word is looked up in the index, and one that no listing has is compared with all words that there
 * are. The words after these are ignored. A title on eBay has up to 80 letters, which is about 15 words.
 */
const MOST_WORDS = 20;

const anyOf = (...texts: string[]): Need => ({ anyOf: texts });

/** All of the needs, or one of the texts instead of them. */
const orElse = (needs: Need[], ...texts: string[]): Need[] =>
  needs.map((need) => ({ ...need, anyOf: [...need.anyOf, ...texts] }));

const GRADER_NAMES = new Map<string, Grader>([
  ...GRADERS.map((grader) => [grader.toLowerCase(), grader] as const),
  ['beckett', 'BGS'],
]);
const SHORT_PRINT = anyOf('sp', 'ssp', 'short print');
const SUPER_SHORT_PRINT = anyOf('ssp', 'super short print');

/** Words that ask for a field, and short names. What was typed counts as well when it can be a name. */
const MEANINGS = new Map<string, Need>([
  ['rookie', { ...anyOf('is:rookie'), later: ['rookie'] }], // Rookie Ticket
  ['rc', { ...anyOf('is:rookie'), later: ['rookie', 'rc'] }], // R.C. Owens
  // Never the name of an insert, because Facsimile Autographs are printed.
  ...['auto', 'autograph', 'autographed', 'signed'].map(
    (word) => [word, anyOf('is:auto')] as const,
  ),
  ...['graded', 'slab', 'slabbed'].map((word) => [word, anyOf('is:graded')] as const),
  ['raw', anyOf('is:raw', 'raw')], // also a wrestling show
  ['ungraded', anyOf('is:raw')],
  ...['serial', 'numbered'].map((word) => [word, anyOf('is:numbered')] as const),
  ['sealed', anyOf('is:sealed', 'sealed')],
  ['wax', anyOf('is:sealed', 'wax')],
  ['box', anyOf('box')], // never the beginning of Boxing
  ['hta', anyOf('jumbo', 'hta')],
  ['mlb', anyOf('baseball')],
  ['nba', anyOf('basketball')],
  ['wnba', anyOf('basketball')],
  ['nfl', anyOf('football')],
  ['nhl', anyOf('hockey')],
  ['ud', anyOf('upperdeck', 'ud')],
  ['opc', anyOf('opeechee', 'opc')],
  ['yg', anyOf('young guns', 'yg')],
  ['sp', SHORT_PRINT],
  ['ssp', SUPER_SHORT_PRINT],
  ['wemby', anyOf('wembanyama', 'wemby')],
  ['sga', anyOf('shai gilgeous', 'sga')],
  ...['authentic', 'altered', 'pristine', 'perfect'].map(
    (word) => [word, anyOf(`g:${word}`, word)] as const, // SP Authentic
  ),
  ...Array.from(
    GRADER_NAMES,
    ([name, grader]) => [name, anyOf(...slabWords(grader, null), name)] as const, // Josh Beckett
  ),
]);

type Read = (found: RegExpExecArray) => Need | Need[] | undefined;

/** A rule reads what stands at the start of a text. undefined = it means something else. */
const rule = (pattern: string, read: Read) =>
  [new RegExp(String.raw`^(?:${pattern})(?!\p{L}|\p{N}|\.\p{N})`, 'u'), read] as const;

const GRADER = `(${[...GRADER_NAMES.keys()].join('|')})`;
/** Not the first number of a copy, as in "psa 1/1". */
const GRADE = String.raw`(10|[1-9](?:\.5)?)(?:\.0)?(?!/ ?\d| of \d)`;
/** The other words on a label. cleanGrade() knows what they mean. */
const LABEL =
  '(?:gem|gm|mint|mt|nm|near|ex|excellent|vg|very|good|gd|fair|fr|poor|pr|pristine|pri|perfect|black label|oc|st|pd|mk|mc)';
/** The words that say a grade without its grader too. */
const CONDITION = '(?:gem|gm|mint|mt|nm|near|ex|excellent|vg|very good)';
/** Between the copy and the run. With a space only before it, as in "#99 /50", the run stands alone. */
const SLASH = '(?:/ ?| / | of )';

/** What is more than a single word. The first rule that fits wins, so the order counts. */
const RULES = [
  // 2023-24, 2023/24 and 2023-2024
  rule(String.raw`\d{4}(?:[-/] ?| [-/] )\d{2,4}`, ([text]) => {
    const year = cleanYear(text);
    return year === undefined ? undefined : anyOf(yearWord(year));
  }),
  // 24-25 is a season or a card number, and 24/25 is a season or one copy.
  rule(String.raw`(\d\d)([-/])(\d\d)`, ([text, first, sign, last]) => {
    if ((Number(first) + 1) % 100 !== Number(last)) return undefined;
    const others = sign === '-' ? [numberWord(text)] : readSerial(text).anyOf;
    return anyOf(`y:19${first}`, `y:20${first}`, ...others);
  }),
  rule(String.raw`(?:# ?)?(\d{1,6})${SLASH}(\d{1,6})`, ([, copy, run]) =>
    readSerial(`${copy}/${run}`),
  ),
  rule('one of one', () => readSerial('1/1')),
  // In "99 /50" the 99 can be any number, and also the copy.
  rule(String.raw`(\d{1,6})(?= (/\d{1,6}))`, ([, number = '', run = '']) =>
    anyOf(...readNumber(number).anyOf, ...readSerial(number + run).anyOf),
  ),
  rule(String.raw`(?:(?:# ?)?/ ?|(?:numbered|#d) to )(\d{1,6})`, ([, run]) =>
    readSerial(`/${run}`),
  ),
  rule('#d(?!-)', () => anyOf('is:numbered')), // #'d
  rule(
    String.raw`(?:# ?|no\. ?)(\p{L}{1,4} \d{1,3}\p{L}?(?!${SLASH}\d)|${WORD}(?:-${WORD})*)`,
    ([, number = '']) => anyOf(numberWord(number)),
  ),

  // psa 10, PSA-10, psa10, psa gem mint 10, PSA 9 MINT and bgs 10 black label
  rule(
    `${GRADER}[ -]?((?:${LABEL}[ /-])*${GRADE}(?:[ /-]${LABEL})*)`,
    ([, name = '', label = '']) => {
      const grader = GRADER_NAMES.get(name);
      const grade = grader && cleanGrade(grader, label.replaceAll(/[/-]/g, ' '));
      return grade === undefined ? undefined : readSlab(name, grade);
    },
  ),
  // bgs 10, which is not a grade of its own: a 10 of Beckett is Pristine or a Black Label.
  rule(`${GRADER}[ -]?${GRADE}`, ([, name = '', grade = '']) => readSlab(name, grade)),
  // 10 psa, but in "judge 5 psa 10" the 5 is the number of the card, and "series 1 psa" is any grade.
  rule(
    `${GRADE} ${GRADER}(?![ -]?(?:${LABEL}[ -])*${GRADE}(?!\\p{N}))`,
    ([, grade = '', name = '']) => {
      const slab = readSlab(name, grade);
      const anyGrade = MEANINGS.get(name)?.anyOf.map((meaning) => `${meaning} ${grade}`) ?? [];
      return slab && orElse([slab], ...anyGrade);
    },
  ),
  // mint 9 and NM-MT 8, as on the label. Also the number MT-5.
  rule(`(?:${CONDITION}[ /-])*${CONDITION}[ -]${GRADE}`, ([text, grade = '']) =>
    anyOf(`g:${grade}`, numberWord(text)),
  ),
  rule('gem[ -]?(?:mint|mt)', () => anyOf('g:10', 'g:bgs g:9.5', 'g:gem')),
  rule(String.raw`[1-9]\.5`, ([grade]) => anyOf(`g:${grade}`)),
  rule('black[ -]label', () => anyOf('g:black g:label', 'black label')),

  rule('super[ -]short[ -]prints?', () => SUPER_SHORT_PRINT),
  // In full it is not the set SP Authentic, which would come first with its base cards.
  rule('short[ -]prints?', () => ({ ...anyOf('ssp', 'short print'), later: ['sp'] })),
  rule('value[ -]box(?:es)?', () => anyOf('blaster', 'value box')),
  // Printed, so it does not ask for a signed card.
  rule('facsimile[ -]auto(?:graph)?s?', () => anyOf('facsimile autograph', 'facsimile auto')),

  // 1-11 is a card number, or two words as in 50-50 Club.
  rule(String.raw`\d+(?:-\d+)+`, ([text]) => anyOf(numberWord(text), text.replaceAll('-', ' '))),
  // us-175 and wsca-rc are card numbers. gilgeous-alexander is a name, and people also write it as one word
  // or as two. judge-99 and rookie-card are only two words.
  rule(`${WORD}(?:-${WORD})+`, ({ 0: text, input }) => {
    const joined = text.replaceAll('-', '');
    const parts = text.split('-').flatMap((part) => readWord(part, false) ?? []);
    const needs = orElse(parts, numberWord(text), joined);
    return text === input ? needs.map((need) => withStart(need, joined)) : needs;
  }),
];

/** 12/99 is one copy, and /99 the whole run. A 1/1 can be stored as /1, so there only the run counts. */
function readSerial(text: string): Need {
  // There is no copy 100/99. As it is, it finds nothing.
  const serial = cleanSerial(text) ?? text;
  // Without a kind it is part of a name: the insert 50/50 Club.
  return anyOf(serial === '1/1' ? 's:/1' : `s:${serial}`, serial);
}

/** Beckett 10 is a grade, or card number 10 of Josh Beckett. TAG 5 is a grade, or card number TAG-5. */
function readSlab(name: string, grade: string): Need | undefined {
  const grader = GRADER_NAMES.get(name);
  if (grader === undefined) return undefined;
  const [number = '', ...words] = grade.toLowerCase().split(' ');
  const slab = slabWords(grader, number).join(' ');
  const others = [`${name} ${numberWord(number)}`, numberWord(name + number)];
  // The words after the number can be a name too: PSA 9 St. Brown.
  if (words.length > 0) others.push(slab);
  return anyOf(
    slabWords(grader, grade).join(' '),
    ...others.map((other) => [other, ...words].join(' ')),
  );
}

/** 86 can be a card number, the year 1986 or a word of a name. We cannot know, so each of them fits. */
function readNumber(text: string): Need {
  const years = /^\d\d$/.test(text) ? [`19${text}`, `20${text}`] : [text];
  const found = years.filter((year) => cleanYear(year) !== undefined);
  return anyOf(numberWord(text), text, ...found.map(yearWord));
}

export function readWord(text: string, isLast: boolean): Need | undefined {
  const word = plainWord(text);
  if (word === undefined) return undefined;
  const meaning = MEANINGS.get(word);
  if (meaning !== undefined) return meaning;
  if (/\p{N}/u.test(word)) return readNumber(word);
  const need = { ...anyOf(word), word };
  return isLast ? withStart(need, word) : need;
}

/** Two letters would make "bo" find Bowman and Bobby, and PSA 1 is not the beginning of PSA 10. */
function withStart(need: Need, start: string): Need {
  return /^[\p{L}\p{M}]{3,}$/u.test(start) ? { ...need, start } : need;
}

/** What stands at the start of a text. Without a need it says nothing. */
function readNext(text: string): { length: number; found: Need[] } {
  for (const [pattern, read] of RULES) {
    const match = pattern.exec(text);
    const found = match === null ? undefined : read(match);
    if (match !== null && found !== undefined) {
      return { length: match[0].length, found: [found].flat() };
    }
  }
  const word = FIRST_WORD.exec(text)?.[0];
  if (word === undefined) return { length: 1, found: [] };
  const need = readWord(word, word === text);
  return { length: word.length, found: need === undefined ? [] : [need] };
}
const FIRST_WORD = new RegExp(`^${WORD}`, 'u');

const EXCLUDED = /(?<!\S)[-\u2010-\u2015\u2212](?:["“”]([^"“”]*)["“”]?|\(([^()]*)\)?)/gu;

/** The parts of -(gold,"psa 9"): words, and phrases in quotes. */
const LISTED = /["“”][^"“”]*["“”]?|[^\s,"“”]+/gu;

/**
 * What someone means who types a search. Any text is fine. Every word has to match, in any order and in any
 * field, and none is left out quietly. Only the last one may be unfinished.
 */
export function readSearch(typed: string): Search {
  const needs: Need[] = [];
  const not: Need[][] = [];
  let before = ''; // the word or number that was read last
  const exclude = (text: string) => {
    const group = readSearch(`${text} `).needs; // the space says that the last word is finished
    if (group.length > 0 && not.length < MOST_WORDS) not.push(group);
  };
  // -"gold refractor" leaves out what has both, and -(gold,silver) what has one of them.
  const others = typed
    .slice(0, MOST_LETTERS)
    .replaceAll(EXCLUDED, (_, phrase?: string, list?: string) => {
      const texts = phrase === undefined ? (list?.match(LISTED) ?? []) : [phrase];
      for (const text of texts) exclude(text);
      return ' ';
    });
  // Cut twice, because one sign can become many letters.
  let rest = ` ${foldText(others)}`.slice(0, MOST_LETTERS);
  while (rest !== '' && needs.length < MOST_WORDS) {
    // A minus after a space and right before a word leaves the word out, as on eBay.
    const [excluded, word] = /^ -([^ -][^ ]*)/.exec(rest) ?? [];
    if (excluded !== undefined) {
      exclude(word ?? '');
      rest = rest.slice(excluded.length);
      continue;
    }
    const { length, found } = readNext(rest);
    const text = rest.slice(0, length);
    rest = rest.slice(length);
    if (found.length === 0) continue;
    if (/^\p{L}{1,4}$/u.test(before) && /^\d{1,4}\p{L}?$/u.test(text)) {
      // US 175 is the number US175, or two words.
      needs.push(...orElse([...needs.splice(-1), ...found], numberWord(before + text)));
    } else {
      needs.push(...found);
    }
    before = text;
  }
  // One text with many dashes can give more.
  return { needs: needs.slice(0, MOST_WORDS), not };
}

/** For a "::tsquery" cast. undefined = nothing was asked for, so everything fits. */
export function toTsQuery({ needs, not }: Search): string | undefined {
  const parts = [
    ...needs.map(eitherOf),
    ...not.map((group) => `!(${group.map(eitherOf).join(' & ')})`),
  ];
  return parts.length === 0 ? undefined : parts.join(' & ');
}

/**
 * What toTsQuery() finds is better when it fits this too: whole words, not beginnings, and real rookies, not
 * only the word. undefined = there is no such difference.
 */
export function toBetterTsQuery({ needs }: Search): string | undefined {
  const isMixed = needs.some(({ later, start }) => later !== undefined || start !== undefined);
  return isMixed
    ? needs.map(({ anyOf: texts }) => eitherOf({ anyOf: texts })).join(' & ')
    : undefined;
}

function eitherOf({ anyOf: texts, later = [], start }: Need): string {
  const meanings = [...texts, ...later].map((text) => text.split(' ').map(quote).join(' & '));
  if (start !== undefined) meanings.push(`${quote(start)}:*`);
  return `(${meanings.join(' | ')})`;
}

const quote = (word: string) => `'${word.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;
