import { describe, expect, it } from 'vitest';

import type { Item } from '../src/offline/copy.ts';
import {
  changedMeanwhile,
  changeOf,
  type Fields,
  fieldsOf,
  isSaved,
  lastCards,
  showingOf,
  without,
} from '../src/screens/capture/item-draft.ts';
import { amountsOf, EMPTY_DRAFT, newItems } from '../src/screens/capture/new-item.ts';
import { notesOf, type Photo } from '../src/screens/capture/photo-text.ts';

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

  it('also when the card was typed in', () => {
    const { player, year, brand, setName, sport } = CARD;
    expect(isSaved({ card: { player, year, brand, setName, sport } }, ITEM)).toBe(true);
    expect(isSaved({ card: { player: 'B', year, brand, setName, sport } }, ITEM)).toBe(false);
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

describe('what there is to say about a photo', () => {
  const photo: Photo = {
    id: 'photo',
    kind: 'back',
    status: 'ready',
    problem: null,
    links: null,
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
});
