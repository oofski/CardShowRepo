import { describe, expect, it } from 'vitest';

import { problemsOf } from '../src/api/refusals.ts';
import type { Item } from '../src/offline/copy.ts';
import type { AddBody } from '../src/offline/entries.ts';
import {
  changedMeanwhile,
  changeOf,
  type Fields,
  fieldsOf,
  isAllSaved,
  isSaved,
  lastCards,
  refusalOf,
  showingOf,
  without,
} from '../src/screens/capture/item-draft.ts';
import { amountsOf, EMPTY_DRAFT, lineOfSlab, newItems } from '../src/screens/capture/new-item.ts';
import {
  missingSides,
  notesOf,
  type Photo,
  photosOfNew,
  toShow,
  waysOf,
} from '../src/screens/capture/photo-text.ts';
import type { Line } from '../src/screens/stock/stock.ts';
import { addOf, photoOf } from './stock-phone.ts';

const CARD = {
  id: 'card-1',
  sport: 'basketball',
  brand: 'Panini',
  year: '2024-25',
  setName: 'Prizm',
  insertName: '',
  cardNumber: '12',
  variation: '',
  parallel: 'Silver',
  player: 'Marcus Vale',
  makerCode: null,
  isAutograph: null,
  isRookie: null,
  source: 'seller',
} as const;
const ITEM: Item = {
  id: 'item-1',
  sellerId: 'seller',
  card: CARD,
  sealedProduct: null,
  slab: { grader: 'PSA', certNumber: '12345678', grade: '10', check: 'not_checked' },
  serial: null,
  priceCents: 42_000,
  costCents: 30_000,
  currency: 'USD',
  visibility: 'private',
  saleState: 'available',
  ships: false,
  inCollection: false,
  isShownInCollection: false,
  takesCollectionOffers: true,
  handedOverOfferId: null,
  photos: [],
  flags: [],
  removal: null,
  version: 3,
  createdAt: '2026-01-02T10:00:00Z',
  updatedAt: '2026-01-02T10:00:00Z',
};

describe('what goes to the API', () => {
  it('is only what somebody has changed', () => {
    const typed = without({ priceCents: 42_000, serial: '12/99' }, fieldsOf(ITEM));
    expect(typed).toEqual({ serial: '12/99' });
    expect(changeOf(typed, undefined, ITEM)).toEqual({ serial: '12/99' });
    expect(changeOf({}, undefined, ITEM)).toBeUndefined();
  });

  it('has a slab as a whole, and null for a card that is in none', () => {
    expect(changeOf({ grade: '9' }, undefined, ITEM)).toEqual({
      slab: { grader: 'PSA', certNumber: '12345678', grade: '9' },
    });
    const raw = { grader: '', certNumber: '', grade: '' } as const;
    expect(changeOf(raw, undefined, ITEM)).toEqual({ slab: null });
    expect(changeOf({ certNumber: ' ' }, undefined, ITEM)).toEqual({
      slab: { grader: 'PSA', grade: '10' },
    });
  });

  it('says that a price and a serial number are gone', () => {
    expect(changeOf({ priceCents: null, serial: ' ' }, undefined, ITEM)).toEqual({
      priceCents: null,
      serial: null,
    });
  });

  it('never has a cost that nobody has typed, nor who can see it', () => {
    const { costCents: _costCents, ...ofStaff } = ITEM;
    const typed = { priceCents: 1, visibility: 'live', ships: true } as const;
    expect(changeOf(typed, undefined, ofStaff)).toEqual({ priceCents: 1 });
    expect(showingOf(typed, ofStaff)).toEqual({ visibility: 'live', ships: true });
    expect(showingOf({ visibility: 'private' }, ITEM)).toBeUndefined();
  });

  it('names a card by its id, or as it was typed', () => {
    const typed = {
      sport: 'golf',
      player: 'A',
      year: '2024',
      brand: 'B',
      setName: 'C',
    } as const;
    expect(changeOf({}, { cardId: 'card-2', card: CARD }, ITEM)).toEqual({ cardId: 'card-2' });
    expect(changeOf({}, { card: typed }, ITEM)).toEqual({ card: typed });
  });
});

describe('a change that the API has already', () => {
  it.each([
    [{ priceCents: 42_000 }, true],
    [{ priceCents: 41_000 }, false],
    [{ serial: null }, true],
    [{ serial: '1/5' }, false],
    [{ serial: 'nothing of that kind' }, false],
    // The API keeps it with the zeros that are missing.
    [{ slab: { grader: 'PSA' as const, certNumber: '0012345678', grade: '10' } }, true],
    [{ slab: { grader: 'PSA' as const, certNumber: '12345678', grade: '9' } }, false],
    [{ slab: { grader: 'PSA' as const, certNumber: '12345678' } }, false],
    [{ slab: null }, false],
    [{ cardId: 'card-1', priceCents: 42_000 }, true],
    [{ cardId: 'card-2', priceCents: 42_000 }, false],
    [{ costCents: 30_000 }, true],
    [{ visibility: 'private' as const, ships: false }, true],
    [{ visibility: 'live' as const }, false],
  ])('%j: %s', (change, is) => {
    expect(isSaved(change, ITEM)).toBe(is);
  });

  it('as the API writes it, and not as it was typed', () => {
    const numbered = { ...ITEM, serial: '12/99' };
    expect(isSaved({ serial: ' 12 / 99' }, numbered)).toBe(true);
    expect(isSaved({ serial: '#12/99', priceCents: 42_000 }, numbered)).toBe(true);
    expect(isSaved({ serial: '13 / 99' }, numbered)).toBe(false);
    expect(isSaved({ serial: null }, numbered)).toBe(false);
  });

  const typed = {
    sport: 'basketball',
    brand: ' panini',
    year: '2024/25',
    setName: '2024-25 Panini Prizm',
    cardNumber: '#12',
    parallel: 'SILVER ',
    player: 'Vale, Marcus',
  } as const;
  it.each([
    [{}, {}, true],
    // The card that the API joins it with says more.
    [{}, { isRookie: true, makerCode: 'CMP071029' }, true],
    [{ player: 'Marcus Vael' }, {}, false],
    [{ cardNumber: '13' }, {}, false],
    [{ parallel: undefined }, {}, false],
    [{ isRookie: true }, {}, false],
    [{ isRookie: true }, { isRookie: true }, true],
    [{ makerCode: 'CODE#CMP071029' }, { makerCode: 'CMP071029' }, true],
    [{ makerCode: 'CMP071029' }, {}, false],
  ])('a card that was typed in with %j, and %j in the catalog: %s', (change, saved, is) => {
    const { parallel, ...card } = { ...typed, ...change };
    const item = { ...ITEM, card: { ...CARD, ...saved } };
    expect(isSaved({ card: { ...card, ...(parallel && { parallel }) } }, item)).toBe(is);
  });

  it.each([
    [{ priceCents: 39_500 }, {}, true],
    [{ priceCents: 39_500, serial: '' }, {}, true], // that was so before
    [{ priceCents: 40_000 }, {}, false],
    [{ priceCents: undefined }, {}, false], // "1,25" is still in the field
    [{ priceCents: 39_500, visibility: 'live' as const }, {}, false],
    [{ priceCents: 39_500, visibility: 'live' as const }, { visibility: 'live' as const }, true],
  ])('all of %j, when the API has $395 and %j: %s', (typed, saved, is) => {
    const item = { ...ITEM, priceCents: 39_500, ...saved };
    expect(isAllSaved(typed, undefined, ITEM, item)).toBe(is);
    expect(isAllSaved(typed, { cardId: 'card-2', card: CARD }, ITEM, item)).toBe(false);
  });

  it('also a box that was typed in', () => {
    const box = { sport: 'baseball', boxType: 'blaster', brand: 'Topps' } as const;
    const sealedProduct = {
      ...box,
      id: 'box',
      name: 'Chrome',
      year: '2025',
      upc: '00036000291452',
      source: 'seller',
    } as const;
    const item = { ...ITEM, card: null, slab: null, sealedProduct };
    const written = { ...box, brand: 'topps ', name: 'CHROME', year: ' 2025' };
    expect(isSaved({ sealedProduct: { ...written, upc: '036000291452' } }, item)).toBe(true);
    expect(isSaved({ sealedProduct: { ...written, year: '2024' } }, item)).toBe(false);
    expect(isSaved({ sealedProduct: { ...written, boxType: 'hobby_box' } }, item)).toBe(false);
    expect(isSaved({ sealedProduct: written }, ITEM)).toBe(false);
  });
});

describe('what the API would not take', () => {
  const card = { sport: 'golf', player: 'A', year: '2024', brand: 'B', setName: 'C' } as const;
  const slab = { grader: 'PSA', certNumber: '12345678' } as const;
  it.each<[AddBody, string[]]>([
    [{ card, slab, serial: '12/99' }, []],
    [{ slab: { grader: 'PSA' } }, []],
    [{ cardId: 'card-1', slab: { ...slab, certNumber: '123' } }, ['/slab/certNumber']],
    [{ card: { ...card, year: '24', makerCode: 'X1' } }, ['/card/year', '/card/makerCode']],
    [{ card, serial: 'abc' }, ['/serial']],
    [
      {
        sealedProduct: { sport: 'golf', boxType: 'case', year: 'x', brand: 'B', name: 'C' },
      },
      ['/sealedProduct/year'],
    ],
  ])('%j: %j', (body, paths) => {
    const refusal = refusalOf(body);
    expect(refusal?.details?.map(({ path }) => path) ?? []).toEqual(paths);
    // Each of them has a sentence of its own.
    const texts = paths.map(problemsOf(refusal));
    expect(texts).not.toContain('Please check this.');
    expect(texts.every(Boolean)).toBe(true);
  });
});

it('shows what somebody else has changed only where this person typed something else', () => {
  const before = fieldsOf(ITEM);
  const after: Fields = { ...before, priceCents: 40_000, serial: '1/5', grade: '9' };
  const typed = { priceCents: 41_000, serial: '1/5', certNumber: '87654321' };
  expect([...changedMeanwhile(typed, before, after)]).toEqual(['priceCents']);
});

it('offers the last cards, each once, and the newest first', () => {
  const item = (id: string, cardId: string, updatedAt: string): Item => ({
    ...ITEM,
    id,
    updatedAt,
    card: { ...CARD, id: cardId },
  });
  const items = [
    item('a', 'old', '2026-01-01'),
    item('b', 'new', '2026-01-05'),
    item('c', 'new', '2026-01-04'),
    item('d', 'this', '2026-01-06'),
    { ...ITEM, id: 'e', card: null },
    ...Array.from({ length: 20 }, (_, index) => item(`f${index}`, `f${index}`, '2025-01-01')),
  ];
  const ids = lastCards(items, 'd').map(({ id }) => id);
  expect(ids.slice(0, 2)).toEqual(['new', 'old']);
  expect(ids).toHaveLength(10);
});

it.each([
  [{ price: '', cost: '' }, true, { priceCents: null }],
  [{ price: '420', cost: '300.5' }, true, { priceCents: 42_000, costCents: 30_050 }],
  // Somebody has switched it off again, or works there and may not send one.
  [{ price: '420', cost: '300' }, false, { priceCents: 42_000 }],
  [{ price: '1,25', cost: '' }, true, undefined],
])('amounts %j, with a cost: %s', (typed, hasCost, amounts) => {
  expect(amountsOf({ ...EMPTY_DRAFT, ...typed }, hasCost)).toEqual(amounts);
});

describe('what goes into the queue', () => {
  const rest = { priceCents: 100, ships: false };
  const box = { what: 'box', upc: '00012345678905' } as const;

  it('one slab, whose grade is only there when somebody has said it', () => {
    const slab = { what: 'slab', grader: 'PSA', certNumber: '12345678' } as const;
    const looking = { state: 'looking' } as const;
    expect(newItems(slab, EMPTY_DRAFT, looking, rest)).toEqual([
      { title: 'PSA 12345678', body: { ...rest, slab: { grader: 'PSA', certNumber: '12345678' } } },
    ]);
    const [graded] = newItems(slab, { ...EMPTY_DRAFT, grade: '9' }, looking, rest);
    expect(graded?.body.slab?.grade).toBe('9');
  });

  it('as many boxes as somebody has, and a question for a box that nobody knows', () => {
    const known = { state: 'known', name: 'Prizm', body: { sealedProductId: 'id' } } as const;
    expect(newItems(box, { ...EMPTY_DRAFT, count: 3 }, known, rest)).toEqual(
      Array.from({ length: 3 }, () => ({
        title: 'Prizm',
        body: { ...rest, sealedProductId: 'id' },
      })),
    );
    expect(newItems(box, EMPTY_DRAFT, { state: 'later' }, rest)).toEqual([
      { title: 'Box 012345678905', body: rest, upc: box.upc },
    ]);
  });
});

it('knows an own slab only by its number and its grader', () => {
  const line = (id: string, grader: 'PSA' | 'CGC'): Line => ({
    id,
    ref: { itemId: id },
    sellerId: 'seller',
    name: { slab: { grader, certNumber: '12345678', grade: null } },
    photo: null,
    priceCents: null,
    isUnnamed: true,
    isHeld: false,
  });
  const lines = [
    { ...line('text', 'PSA'), name: 'PSA 12345678' },
    line('a', 'CGC'),
    line('b', 'PSA'),
  ];
  expect(lineOfSlab(lines, 'PSA', '12345678')?.id).toBe('b');
  expect(lineOfSlab(lines, 'BGS', '12345678')).toBeUndefined();
  expect(lineOfSlab(lines, 'PSA', '87654321')).toBeUndefined();
});

describe('what there is to say about a photo', () => {
  const photo: Photo = {
    id: 'photo',
    kind: 'back',
    status: 'ready',
    problem: null,
    links: null,
    cut: null,
    corners: null,
    settings: null,
    checks: { cornerState: 'found', foundCorners: null, warnings: [] },
    certCheck: 'match',
    createdAt: '2026-01-02T10:00:00Z',
  };
  const notes = (change: Partial<Photo>) => notesOf({ ...photo, ...change }, ITEM.slab);

  it('a number that is another one can never be accepted', () => {
    const [note, ...others] = notes({ certCheck: 'differs' });
    expect(note).toMatchObject({ kind: 'bad', ways: ['again', 'number'] });
    expect(others).toEqual([]);
    const all = notes({
      certCheck: 'differs',
      checks: { cornerState: 'unsure', foundCorners: null, warnings: ['blurred'] },
    });
    expect(all.flatMap(({ ways }) => ways)).not.toContain('confirm');
  });

  it('a number that nobody can read is compared by the person, once the corners are right', () => {
    expect(notes({ certCheck: 'unreadable' })).toEqual([
      {
        kind: 'warn',
        text: 'We cannot read the number here. Is it PSA 12345678 on the label?',
        ways: ['confirm', 'again'],
      },
    ]);
    const checks = { cornerState: 'not_found', foundCorners: null, warnings: [] } as const;
    const unsure = notes({ certCheck: 'unreadable', checks: { ...checks, warnings: [] } });
    expect(unsure.map(({ ways }) => ways)).toEqual([['corners', 'again']]);
  });

  it('says nothing about a photo that has not arrived, and why one was refused', () => {
    expect(notes({ status: 'waiting' })).toEqual([]);
    expect(notes({ status: 'rejected', problem: 'heic' })[0]).toMatchObject({
      kind: 'bad',
      ways: ['again'],
    });
    // It never says that the slab is real.
    expect(notes({})).toEqual([
      { kind: 'good', text: 'The code in the photo has this number.', ways: [] },
    ]);
  });

  it('a front that was refused goes when there is another one, here or at the API', () => {
    const refused = { ...photo, id: 'refused', kind: 'front', status: 'rejected' } as const;
    const later = { ...photo, id: 'later', createdAt: '2026-01-02T10:05:00Z' };
    const ids = (photos: Photo[], unsent: Photo['kind'][] = []) =>
      toShow(photos, unsent).map(({ id }) => id);
    expect(ids([refused, later])).toEqual(['refused', 'later']); // the other one is a back
    expect(ids([refused, { ...later, kind: 'front' }])).toEqual(['later']);
    expect(ids([refused], ['front'])).toEqual([]);
    expect(ids([refused], ['back'])).toEqual(['refused']);
    // The place of one that never arrived takes nothing away.
    expect(ids([refused, { ...later, kind: 'front', status: 'waiting' }])).toEqual(['refused']);
    // Of these a card can have several.
    const other = { ...refused, kind: 'other' } as const;
    expect(ids([other, { ...later, kind: 'other' }], ['other'])).toEqual(['refused', 'later']);
    // An older one that shows stays until the new one is there.
    expect(
      ids([
        { ...refused, status: 'ready' },
        { ...later, kind: 'front' },
      ]),
    ).toHaveLength(2);
  });

  it('corners can always be set again, and a side be taken again', () => {
    expect(waysOf(photo)).toEqual(['corners', 'again']);
    expect(waysOf({ ...photo, checks: null })).toEqual(['again']); // of a box
    // An example of the test world is a finished file, without a photo from which it could be made again.
    const links = { large: 'l', thumbnail: 't', original: null };
    expect(waysOf({ ...photo, links })).toEqual(['again']);
    expect(waysOf({ ...photo, links: { ...links, original: 'o' } })).toEqual(['corners', 'again']);
    expect(waysOf({ ...photo, status: 'processing' })).toEqual([]);
    expect(waysOf({ ...photo, kind: 'other' })).toEqual([]);
  });

  it('asks for the side that is missing', () => {
    expect(missingSides([])).toEqual(['front', 'back']);
    expect(missingSides(['front', 'other'])).toEqual(['back']);
    expect(missingSides(['back'])).toEqual(['front']);
    expect(missingSides(['back', 'front'])).toEqual([]);

    const card = addOf({ itemId: 'item', state: 'done' });
    const front = photoOf({ addId: card.id });
    const back = photoOf({ itemId: 'item' }, { side: 'back' });
    expect(photosOfNew([card], card)).toEqual({ count: 0, next: ['front', 'back'] });
    expect(photosOfNew([card, front, photoOf({ itemId: 'x' })], card)).toEqual({
      count: 1,
      next: ['back'],
    });
    expect(photosOfNew([card, front, back], card)).toEqual({ count: 2, next: ['front', 'back'] });
  });
});
