import { describe, expect, it } from 'vitest';

import {
  cardWords,
  type Copy,
  copyWords,
  type Grader,
  GRADERS,
  GRADES,
  boxWords,
  readSearch,
  type CardFacts,
  type CardIdentity,
  factWords,
  toBetterTsQuery,
  toTsQuery,
} from '../src/index.ts';
import { fits, HOSTILE, isBetter } from './search-in-memory.ts';

/** The words of one copy of a card. */
function listing(change: Partial<CardIdentity & CardFacts & Copy>): string[] {
  const card: CardIdentity & CardFacts & Copy = {
    sport: 'baseball',
    brand: 'Topps',
    year: '2022',
    setName: 'Chrome',
    insertName: '',
    cardNumber: '',
    variation: '',
    parallel: '',
    player: 'Aaron Judge',
    isAutograph: null,
    isRookie: null,
    serial: null,
    grader: null,
    grade: null,
    ...change,
  };
  return [...cardWords(card), ...factWords(card), ...copyWords(card)];
}
const slab = (grader: Grader, grade: string) => listing({ grader, grade });
const finds = (typed: string, words: string[]) => fits(readSearch(typed), words);

describe('a grade', () => {
  it('finds itself, and never another number or grader', () => {
    const slabs = GRADERS.flatMap((grader) => GRADES[grader].map((grade) => ({ grader, grade })));
    for (const { grader, grade } of slabs) {
      const found = slabs.filter((one) => finds(`${grader} ${grade}`, slab(one.grader, one.grade)));
      expect(found).toContainEqual({ grader, grade });
      const numberOf = (text: string) => text.split(' ')[0];
      expect(new Set(found.map((one) => `${one.grader} ${numberOf(one.grade)}`))).toEqual(
        new Set([`${grader} ${numberOf(grade)}`]),
      );
    }
  });

  // All that cleanGrade() leaves out, and the short forms of what it keeps.
  it.each<[Grader, string, string[]]>([
    ['SGC', '2', 'gem gm mt mint nm ex excellent vg good gd near very fair fr'.split(' ')],
    ['PSA', '1', ['pr', 'poor']],
    ['SGC', '10 Pristine', ['pri', 'pristine']],
    ['CGC', '10 Perfect', ['perfect']],
  ])('of %s %s can have these labels, before and after the number: %j', (grader, grade, labels) => {
    const [number = ''] = grade.split(' ');
    const typed = labels.flatMap((label) => [`${number} ${label}`, `${label} ${number}`]);
    const found = (words: string[]) => typed.filter((one) => finds(`${grader} ${one}`, words));
    expect(found(slab(grader, grade))).toEqual(typed);
    expect(found(slab(grader, '3'))).toEqual([]);
  });

  it.each([
    ['PSA 9 MINT', 'PSA', '9'], // the end of many titles
    ['PSA 8 NM-MT (OC)', 'PSA', '8 OC'],
    ['sgc 8 nm/mt', 'SGC', '8'],
    ['psa ex-mt 6', 'PSA', '6'],
    ['PSA 10.', 'PSA', '10'],
    ['GEM MT 10 PSA', 'PSA', '10'],
    ['bgs 10', 'BGS', '10 Pristine'],
    ['pristine 10 bgs', 'BGS', '10 Pristine'],
    ['beckett black label', 'BGS', '10 Black Label'],
    ['cgc gem mint', 'CGC', '9.5 Gem Mint'],
    ['9.5', 'CGC', '9.5'],
    ['tag', 'TAG', '9'],
    ['bgs 9.0', 'BGS', '9'],
    ['sgc 2.5 gd+', 'SGC', '2.5'],
    ['psa 9 mc', 'PSA', '9 MC'],
    ['mint 9', 'PSA', '9'],
    ['nm-mt 8', 'PSA', '8'],
    ['near mint 7', 'PSA', '7'],
    ['near mint-mint 8', 'PSA', '8'],
    ['excellent 5', 'SGC', '5'],
    ['very good 3', 'PSA', '3'],
    ['nm 7', 'PSA', '7'],
    ['ex-mt 6', 'SGC', '6'],
    ['vg-ex 4', 'PSA', '4'],
    ['gem-mint-10', 'PSA', '10'],
    ['altered', 'PSA', 'Authentic Altered'],
    ['authentic', 'PSA', 'Authentic'],
    ['perfect', 'CGC', '10 Perfect'],
  ] as const)('%j finds %s %s', (typed, grader, grade) => {
    expect(finds(typed, slab(grader, grade))).toBe(true);
  });

  it.each([
    ['cgc 9.5 gem mint', 'CGC', '9.5'], // worth less than a Gem Mint
    ['bgs 10 pristine', 'BGS', '10 Black Label'],
    ['psa pristine 10', 'PSA', '10'], // PSA has no such grade
    ['psa 9 oc', 'PSA', '9'],
    ['psa 100', 'PSA', '10'],
    ['judge black', 'BGS', '10 Black Label'], // asks for a parallel
    ['10', 'PSA', '10'], // the number of a card
    ['mint 9', 'PSA', '8'],
    ['nm-mt 8', 'PSA', '9'],
  ] as const)('%j does not find %s %s', (typed, grader, grade) => {
    expect(finds(typed, slab(grader, grade))).toBe(false);
  });
});

describe('numbers next to each other', () => {
  const series1 = listing({ setName: 'Series 1', grader: 'PSA', grade: '10' });
  const judge5 = listing({ cardNumber: '5', grader: 'PSA', grade: '10' });
  const luka = listing({
    player: 'Luka Dončić',
    year: '2018-19',
    cardNumber: '280',
    serial: '7/10',
  });

  it.each<[string, string[]]>([
    ['judge 5 psa 10', judge5],
    ['psa 10 judge 5', judge5],
    ['luka 280 2018-19', luka],
    ['luka 2018-19 280', luka],
    ['luka 7/10 #280', luka],
    ['doncic 18-19', luka],
    ['wemby rc 136', listing({ player: 'Victor Wembanyama', cardNumber: '136', isRookie: true })],
    ['t206 1909-11', listing({ year: '1909-11', setName: 'T206' })],
    ["'99-00", listing({ year: '1999-00' })],
    ['#us 175', listing({ cardNumber: 'US175' })],
    ['series-2', listing({ setName: 'Series 2' })],
    ['1987 topps', listing({ year: '2022', insertName: '1987 Topps' })],
    ['24-25', listing({ cardNumber: '24-25' })],
    // A name with a number before the grader
    ['topps series 1 psa', series1],
    ['series 1 psa gem mint', series1],
    ['series-1 psa', series1],
    ['series 1 psa authentic', listing({ setName: 'Series 1', grader: 'PSA', grade: 'Authentic' })],
    ['series 1 tag team', listing({ setName: 'Series 1', insertName: 'Tag Team' })],
    // Letters that are also a short name, a grader or a field
    ['sp 5', listing({ cardNumber: 'SP-5' })],
    ['rc 5', listing({ cardNumber: 'RC-5' })],
    ['tag 5', listing({ cardNumber: 'TAG-5' })],
    ['tag-5', listing({ cardNumber: 'TAG-5' })],
    ['tag 12', listing({ cardNumber: 'TAG-12' })],
    ['auto 5', listing({ cardNumber: 'AUTO-5' })],
    ['mt 5', listing({ cardNumber: 'MT-5' })],
    ['jeter sp 5', listing({ player: 'Derek Jeter', setName: 'SP', cardNumber: '5' })],
  ])('%j finds the card', (typed, words) => {
    expect(finds(typed, words)).toBe(true);
  });

  it.each<[string, string[]]>([
    ['judge 10 psa 5', judge5],
    ['judge #10', judge5],
    ['2019 luka', luka],
    ['#7/10', judge5],
    ['1-11', listing({ cardNumber: '111' })],
    ['psa 9.8', listing({ cardNumber: '8', grader: 'PSA', grade: '9' })],
    ['10 psa', listing({ cardNumber: '10', grader: 'PSA', grade: '9' })],
    ['sp 5', listing({ cardNumber: '5' })],
    ['1-11', listing({ year: '2011', setName: 'Series 1' })],
  ])('%j does not find it', (typed, words) => {
    expect(finds(typed, words)).toBe(false);
  });
});

describe('a serial number', () => {
  const one = listing({ serial: '1/99' });
  it.each<[string, string[], boolean]>([
    ["#'d /99", one, true],
    ['numbered to 99', one, true],
    ['01/99', one, true],
    ['1 of 99', one, true],
    ['judge/99', one, true],
    ['/9', one, false],
    ['2/99', one, false],
    ['1/1', one, false],
    ['100/99', one, false],
    ['1/1', listing({ serial: '1/1' }), true],
    ['one of one', listing({ serial: '/1' }), true],
    ['99', one, false],
    ['12/15', listing({ year: '2012' }), false], // not a season
    ['one of one', one, false],
    ["#'d to 99", one, true],
    ['# 1/99', one, true],
  ])('%j for %j', (typed, words, isFound) => {
    expect(finds(typed, words)).toBe(isFound);
  });
});

describe('a run after another number', () => {
  const gold = listing({ cardNumber: '99', serial: '7/50' });
  const superfractor = listing({ serial: '1/1', grader: 'PSA', grade: '10' });
  it.each<[string, string[], boolean]>([
    ['judge #99 /50', gold, true],
    ['judge 99 /50', gold, true],
    ['judge 2022 /50', gold, true],
    ['judge 2022-23 /50', gold, true],
    ['judge 7 /50', gold, true], // the copy, with a space too many
    ['judge 7 / 50', gold, true],
    ['judge #99 7/50', gold, true],
    ['judge 2022 /25', gold, false], // a run of 25, and not the season 2022-25
    ['judge 98 /50', gold, false],
    ['us 175 /50', listing({ cardNumber: 'US175', serial: '/50' }), true],
    ['judge series 2 /50', listing({ setName: 'Series 2', serial: '7/50' }), true],
    ['judge 2022 -23', gold, true], // without 23
    [
      'garnett #kg 12/50',
      listing({ player: 'Kevin Garnett', cardNumber: 'KG', serial: '12/50' }),
      true,
    ],
    [
      'garnett #kg 12 of 50',
      listing({ player: 'Kevin Garnett', cardNumber: 'KG', serial: '12/50' }),
      true,
    ],
    // The first number of a copy is not a grade.
    ['judge psa 1/1', superfractor, true],
    ['judge psa 1 of 1', superfractor, true],
    ['judge psa gem mint 1/1', superfractor, true],
    ['judge gem mint 1/1', superfractor, true],
    ['judge psa 10 1/1', superfractor, true],
    ['judge psa 10 /1', superfractor, true],
    ['judge psa 9 /1', superfractor, false],
    ['bgs 9/25', listing({ serial: '9/25', grader: 'BGS', grade: '9.5' }), true],
  ])('%j for %j: %s', (typed, words, isFound) => {
    expect(finds(typed, words)).toBe(isFound);
  });
});

describe('a word for a field, or a short name', () => {
  it.each<
    [string[], Partial<CardIdentity & CardFacts & Copy>, Partial<CardIdentity & CardFacts & Copy>]
  >([
    [
      ['auto', 'autos', 'autograph', 'autographs', 'autographed', 'signed'],
      { isAutograph: true },
      { insertName: 'Facsimile Autographs Auto Signed' },
    ],
    [['rc', 'rcs', 'rookie', 'rookies', 'rookie card'], { isRookie: true }, {}],
    [['graded', 'slab', 'slabs', 'slabbed'], { grader: 'TAG', grade: '8' }, {}],
    [['raw', 'ungraded'], {}, { grader: 'TAG', grade: '8' }],
    [['numbered', 'serial numbered', "#'d", 'serial #/99'], { serial: '1/99' }, {}],
    [['serial numbered to 99', 'serial numbered /99'], { serial: '1/99' }, { serial: '1/50' }],
    [['mlb'], { sport: 'baseball' }, { sport: 'other' }],
    [['nba', 'wnba'], { sport: 'basketball' }, {}],
    [['nfl'], { sport: 'football' }, {}],
    [['nhl'], { sport: 'hockey' }, {}],
    [['ud', 'upperdeck'], { brand: 'Upper Deck' }, {}],
    [['opc', 'opeechee'], { brand: 'O-Pee-Chee' }, {}],
    [['yg'], { insertName: 'Young Guns' }, {}],
    [['wemby'], { player: 'Victor Wembanyama' }, {}],
    [['sga'], { player: 'Shai Gilgeous-Alexander' }, {}],
    [['senior', 'sr'], { player: 'Ken Griffey Sr.' }, {}],
    [['judge black label'], { grader: 'BGS', grade: '10 Black Label' }, {}],
  ])('%j', (typed, yes, no) => {
    expect(typed.filter((one) => !finds(one, listing(yes)))).toEqual([]);
    expect(typed.filter((one) => finds(one, listing(no)))).toEqual([]);
  });

  it.each(
    'raw sealed wax hta ud opc yg sp ssp wemby sga authentic altered pristine perfect'.split(' '),
  )('%j can also be a part of a name', (typed) => {
    expect(finds(typed, listing({ insertName: typed, grader: 'PSA', grade: '8' }))).toBe(true);
  });

  it.each('and of the with for card cards lot lots trading sport sports'.split(' '))(
    '%j says nothing',
    (typed) => {
      expect(readSearch(`judge ${typed}`)).toEqual(readSearch('judge '));
    },
  );
});

describe('a word with a dash', () => {
  it.each<[string, string[]]>([
    ['rookie-card', listing({ isRookie: true })],
    ['1952-topps', listing({ year: '1952' })],
    ['topps-1952', listing({ year: '1952' })],
    ['judge-99', listing({ cardNumber: '99' })],
    ['sp-authentic', listing({ setName: 'SP Authentic' })],
    ['wsca-rc', listing({ cardNumber: 'WSCA-RC' })],
    [
      'value-box',
      boxWords({ sport: 'golf', brand: 'Topps', year: '2024', name: '', boxType: 'blaster' }),
    ],
    ['facsimile-autographs', listing({ insertName: 'Facsimile Autographs' })],
    ['50-50 club', listing({ insertName: '50/50 Club' })],
  ])('%j can be more than one word', (typed, words) => {
    expect(finds(typed, words)).toBe(true);
  });

  it('is left out only when all of it is there', () => {
    const sga = listing({ player: 'Shai Gilgeous-Alexander', cardNumber: '175' });
    expect(finds('topps -gilgeous-alexander', sga)).toBe(false);
    expect(finds('topps -kawhi-alexander', sga)).toBe(true);
    expect(finds('topps -us-175', sga)).toBe(true);
    expect(finds('topps -us-175', listing({ cardNumber: 'US175' }))).toBe(false);
  });
});

describe('a word with two meanings', () => {
  it.each<[string, string[]]>([
    ['psa 9 st. brown', listing({ player: 'Amon-Ra St. Brown', grader: 'PSA', grade: '9' })],
    ['cgc 10 perfect game', listing({ insertName: 'Perfect Game', grader: 'CGC', grade: '10' })],
    ['ohtani 50/50 club', listing({ player: 'Shohei Ohtani', insertName: '50/50 Club' })],
    ['gold /50', listing({ parallel: 'Gold /50' })],
    ['bowman u c.j. stroud', listing({ brand: 'Bowman', setName: 'U', player: 'C.J. Stroud' })],
    ['ginter x j. r. smith', listing({ setName: 'Allen & Ginter X', player: 'J.R. Smith' })],
    ['josh beckett', listing({ player: 'Josh Beckett' })],
    ['josh beckett 10', listing({ player: 'Josh Beckett', cardNumber: '10' })],
    ['tag team', listing({ insertName: 'Tag Team' })],
    ['pristine', listing({ setName: 'Pristine' })],
    ['black label', listing({ parallel: 'Black Label' })],
    ['rc owens', listing({ player: 'R.C. Owens' })],
    ['junior caminero', listing({ player: 'Junior Caminero' })],
    ['short prints', listing({ variation: 'SP' })],
    ['sp', listing({ variation: 'Short Print' })],
    ['super short print', listing({ variation: 'SSP' })],
    ['facsimile autographs', listing({ insertName: 'Base Facsimile Autographs' })],
    ['constructor', listing({ player: 'Constructor' })], // a name that every object has
  ])('%j finds the name', (typed, words) => {
    expect(finds(typed, words)).toBe(true);
  });

  it('puts real rookies before the word Rookie', () => {
    const search = readSearch('judge rookies');
    const real = listing({ isRookie: true });
    const named = listing({ insertName: 'Super Rookies' });
    expect([real, named].map((words) => fits(search, words))).toEqual([true, true]);
    expect([real, named].map((words) => isBetter(search, words))).toEqual([true, false]);
  });

  it('does not take the two numbers of a copy for two words', () => {
    expect(finds('1/1', listing({ setName: 'Series 1' }))).toBe(false);
  });

  it('knows that a box is a box, and boxing a sport', () => {
    const boxing = listing({ sport: 'boxing', player: 'Muhammad Ali' });
    expect(finds('box', boxing)).toBe(false);
    expect(finds('boxi', boxing)).toBe(true);
    const box = { sport: 'baseball', brand: 'Topps', year: '2024', name: 'Chrome' } as const;
    const blaster = boxWords({ ...box, boxType: 'blaster' });
    const typed = ['value box', 'blaster', 'sealed chrome', 'wax boxes', 'raw', 'hobby box'];
    expect(typed.filter((one) => finds(one, blaster))).toEqual(typed.slice(0, 4));
    expect(finds('hta', boxWords({ ...box, boxType: 'jumbo_box' }))).toBe(true);
    expect(finds('upperdeck', boxWords({ ...box, brand: 'Upper Deck', boxType: 'case' }))).toBe(
      true,
    );
    const boxTypes = (['hanger', 'tin', 'fat_pack'] as const).map((boxType) => ({
      ...box,
      boxType,
    }));
    expect(boxTypes.map((one) => finds('box', boxWords(one)))).toEqual([true, true, false]);
  });
});

describe('the last word', () => {
  it.each([
    ['wan', true],
    ['judge wan', false],
    ['jean-l', true],
    ['jeanlu', true],
    ['wa', false],
    ['wan ', false], // the space says that it is finished
    ['wan luc', false],
  ])('may be unfinished from three letters on: %j', (typed, isFound) => {
    expect(finds(typed, listing({ player: 'Jean-Luc Wanderson' }))).toBe(isFound);
  });

  it('is never the beginning of a number, a grade or another fact', () => {
    const card = listing({ year: '2023-24', cardNumber: 'NNO175', isRookie: true });
    const words = [...card, ...copyWords({ serial: '10/50', grader: 'SGC', grade: '9' })];
    const typed = ['gra', 'grade', 'run', 'cop', 'nno', 'num', 'sgc1', '202', '17'];
    expect(typed.filter((one) => finds(one, words))).toEqual([]);
  });

  it('puts whole words before beginnings', () => {
    const search = readSearch('will');
    expect(isBetter(search, listing({ player: 'Will Smith' }))).toBe(true);
    expect(isBetter(search, listing({ player: 'Caleb Williams' }))).toBe(false);
    expect(toBetterTsQuery(search)).toBe("('will')");
    expect(toBetterTsQuery(readSearch('will 10'))).toBeUndefined();
  });
});

describe('a minus', () => {
  const judge = listing({ grader: 'PSA', grade: '9', isRookie: true });
  it.each([
    ['-psa', false],
    ['judge -psa10', true],
    ['judge -psa9', false],
    ['judge -rookies', false],
    ['judge -2022', false],
    ['judge -2023', true],
    ['judge -top', true], // only the whole word
    ['judge - psa', true], // only a dash
    ['chrome-judge', true],
    ['judge -the', true],
    ['judge –psa', false], // what a phone makes of it
    ['judge -"psa 9"', false],
    ['judge -“psa 9”', false],
    ['judge -"9 psa"', false],
    ['judge -"psa 10"', true],
    ['judge -"chrome psa 10"', true], // only what has all of it
    ['judge -(auto,psa)', false],
    ['judge -(auto psa)', false],
    ['judge -(auto, relic)', true],
    ['judge -("psa 9")', false],
    ['judge -("psa 10", "chrome auto")', true], // phrases stay whole
    ['judge -"chrome', false], // still being typed
    ['judge -"" -() -(', true],
  ])('%j finds a PSA 9: %s', (typed, isFound) => {
    expect(finds(typed, judge)).toBe(isFound);
  });
});

describe('any text', () => {
  it.each(['', ' ', 'the card of', '#', '-', '.', '\0', '❤️', '!?&|', '\ud800'])(
    '%j asks for nothing',
    (typed) => {
      expect(toTsQuery(readSearch(typed))).toBeUndefined();
    },
  );

  it('ignores what is not a word next to one', () => {
    const typed = ['𝐎𝐡𝐭𝐚𝐧𝐢', 'ohtani ❤️', '"ohtani"', 'ohtani\0', '*ohtani*', '\u200bohtani'];
    expect(typed.map((one) => readSearch(one).needs[0]?.anyOf)).toEqual(
      typed.map(() => ['ohtani']),
    );
  });

  it('looks at a limited number of words', () => {
    expect(readSearch('1 '.repeat(100)).needs).toHaveLength(20);
    expect(readSearch('-a '.repeat(60)).not).toHaveLength(20);
    expect(readSearch('ab-'.repeat(60)).needs).toHaveLength(20);
    const longest = Math.max(
      ...HOSTILE.flatMap((typed) => (toTsQuery(readSearch(typed)) ?? '').split(' ')).map(
        (word) => new TextEncoder().encode(word).length,
      ),
    );
    expect(longest).toBeLessThan(2_046);
  });

  it('is read quickly, also when it is made to be slow', () => {
    const more = [
      'gem mint ',
      'psa mint ',
      '1/',
      'a.b ',
      'super short ',
      'fractor-',
      'が',
      'a-',
      '1',
    ];
    const start = performance.now();
    for (const piece of more) listing({ player: piece.repeat(20_000 / piece.length) });
    for (const piece of [...HOSTILE, ...more]) {
      const long = piece.repeat(100_000 / (piece.length || 1));
      readSearch(long);
      readSearch(`${long}!`);
    }
    expect(performance.now() - start).toBeLessThan(10_000);
  });
});

it('puts real short prints before a set that is called SP', () => {
  const [real, base] = [
    listing({ variation: 'Short Print' }),
    listing({ brand: 'Upper Deck', setName: 'SP Authentic' }),
  ];
  for (const typed of ['judge short print', 'short prints']) {
    expect([finds(typed, real), finds(typed, base)]).toEqual([true, true]);
    expect([isBetter(readSearch(typed), real), isBetter(readSearch(typed), base)]).toEqual([
      true,
      false,
    ]);
  }
});

it('never lets what someone leaves out take the place of what they want', () => {
  const others = Array.from({ length: 25 }, (_, index) => `w${index}`);
  for (const typed of [
    `judge chrome -(${others.join(',')})`,
    `-${others.join(' -')} judge chrome`,
  ]) {
    const { needs, not } = readSearch(typed);
    expect(needs.map((need) => need.word)).toEqual(['judge', 'chrome']);
    expect(not).toHaveLength(20);
  }
});
