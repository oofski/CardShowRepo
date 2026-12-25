import { describe, expect, it } from 'vitest';

import {
  boxWords,
  cardWords,
  copyWords,
  countExtraWords,
  type CardFacts,
  type CardIdentity,
  factWords,
} from '../src/index.ts';

const CARD: CardIdentity & CardFacts = {
  sport: 'baseball',
  brand: 'Upper Deck',
  year: '2023-24',
  setName: 'Allen & Ginter',
  insertName: '',
  cardNumber: 'US-175',
  variation: '',
  parallel: '',
  player: 'Ronald Acuña',
  isAutograph: null,
  isRookie: null,
};
const wordsOf = (change: Partial<CardIdentity & CardFacts>) => {
  const card = { ...CARD, ...change };
  return [...cardWords(card), ...factWords(card)];
};

describe('the words of a card', () => {
  it('come from its names, its year and its number', () => {
    const names = 'baseball upper deck upperdeck allen ginter ronald acuna'.split(' ');
    expect(cardWords(CARD).toSorted()).toEqual([...names, 'y:2023', 'n:us175'].toSorted());
  });

  it.each<[string, Partial<CardIdentity & CardFacts>, string[]]>([
    ['initials', { player: 'C.J. Stroud' }, ['cj', 'stroud']],
    ['initials with spaces', { player: 'C J Stroud' }, ['cj', 'stroud']],
    ['an apostrophe', { player: 'Ja’Marr O´Neal' }, ['jamarr', 'oneal']],
    ['a name in two parts', { player: 'Ha-Seong Kim' }, ['ha', 'seong', 'haseong', 'kim']],
    ['two players', { player: 'Trout / Ohtani' }, ['trout', 'ohtani']],
    ['Junior', { player: 'Junior Caminero' }, ['jr', 'caminero']],
    ['another script', { player: '大谷翔平' }, ['大谷翔平']],
    ['signs as phones write them', { brand: 'Panini®️', parallel: 'Prizm™️' }, ['panini', 'prizm']],
    ['a fractor in one word', { parallel: 'X-Fractors' }, ['xfractor']],
    ['a fractor in two words', { parallel: 'Super Fractor' }, ['superfractor']],
    ['plurals of card words', { insertName: 'Rookie Autographs' }, ['rookie', 'autograph']],
  ])('are the same for every spelling: %s', (_, change, words) => {
    const added = new Set(wordsOf(change)).difference(new Set(cardWords(CARD)));
    expect([...added].toSorted()).toEqual(words.toSorted());
  });

  it('say that it is a rookie or signed only when someone has said so', () => {
    const facts = (isRookie: boolean | null, isAutograph: boolean | null) =>
      wordsOf({ insertName: 'Rookie Autographs', isRookie, isAutograph }).filter((word) =>
        word.startsWith('is:'),
      );
    expect(facts(true, true).toSorted()).toEqual(['is:auto', 'is:rookie']);
    expect([...facts(false, false), ...facts(null, null)]).toEqual([]);
  });

  it('are never empty, which Postgres would refuse', () => {
    expect(wordsOf({ brand: '***', cardNumber: '', player: '-' })).not.toContain('');
  });
});

it('gives a box the words of its type', () => {
  const box = { sport: 'football', brand: 'Panini', year: '2024', name: 'Prizm' } as const;
  const typeWords = (boxType: Parameters<typeof boxWords>[0]['boxType']) =>
    boxWords({ ...box, boxType }).slice(3);
  expect(typeWords('hobby_box')).toEqual(['hobby', 'box', 'y:2024', 'is:sealed']);
  expect(typeWords('blaster')).toEqual(['blaster', 'box', 'y:2024', 'is:sealed']);
  expect(typeWords('fat_pack')).toEqual(['fat', 'pack', 'y:2024', 'is:sealed']);
});

describe('the words of a copy', () => {
  it.each<[string, Parameters<typeof copyWords>[0], string[]]>([
    ['raw', { serial: null, grader: null, grade: null }, ['is:raw']],
    ['one grade', { serial: null, grader: 'PSA', grade: '10' }, ['is:graded', 'g:psa', 'g:10']],
    [
      'a grade with words',
      { serial: null, grader: 'CGC', grade: '9.5 Gem Mint' },
      ['is:graded', 'g:cgc', 'g:9.5', 'g:gem', 'g:mint'],
    ],
    ['no grade yet', { serial: null, grader: 'TAG', grade: null }, ['is:graded', 'g:tag']],
    [
      'numbered',
      { serial: '12/99', grader: null, grade: null },
      ['is:raw', 'is:numbered', 's:12/99', 's:/99'],
    ],
    [
      'only the run is known',
      { serial: '/99', grader: null, grade: null },
      ['is:raw', 'is:numbered', 's:/99'],
    ],
  ])('%s', (_, copy, words) => {
    expect(copyWords(copy)).toEqual(words);
  });
});

it.each<[Partial<CardIdentity & CardFacts>, number]>([
  [{}, 0],
  [{ insertName: 'Base Set' }, 0],
  [{ parallel: 'Gold Refractor' }, 2],
  [{ parallel: 'Gold Wave Refractor' }, 3],
  [{ insertName: 'Gold Stars', parallel: 'Gold' }, 2],
  [{ setName: 'Prizm', parallel: 'Silver Prizm' }, 1], // Prizm says nothing new
  [{ parallel: 'Red-White and Blue' }, 3],
])('counts the words that say more than the set and the player: %j is %i', (change, count) => {
  expect(countExtraWords({ ...CARD, ...change })).toBe(count);
});
