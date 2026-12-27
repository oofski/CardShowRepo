import { auditLog, cards, items, sellerAccounts } from '@app/db';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

type Response = Awaited<ReturnType<TestApi['call']>>;
const errorOf = (response: Response) => {
  const { error } = response.json<{
    error: { code: string; details?: { path: string; issue: string }[] };
  }>();
  return [error.code, ...(error.details ?? []).map(({ path, issue }) => `${path} ${issue}`)];
};

const sendItems = (who: Person, file: string | Buffer, query = '') =>
  api.call(who, 'POST', `/v1/items/import${query}`, file);

async function addSeller(): Promise<{ owner: Person; sellerId: string }> {
  const owner = await api.addPerson();
  return { owner, sellerId: await api.addSeller(owner, { plan: 'free' }) };
}
const countItems = (sellerId: string) => api.db.$count(items, eq(items.sellerId, sellerId));

const HEADER =
  'Sport,Brand,Year,Set,Card #,Player,Parallel,Serial,Grader,Grade,Cert #,Price,Cost,Qty';

describe('importing an inventory', () => {
  it('reads 300 columns, and refuses 400,000 before they keep everybody else waiting', async () => {
    const { owner } = await addSeller();
    const file = (columns: number, rows: number) =>
      `Sport,Brand,Year,Set,Player${','.repeat(columns - 5)}\n${'Golf,Upper Deck,2001,Golf,Tiger\n'.repeat(rows)}`;
    const read = await sendItems(owner, file(300, 3));
    expect(read.json()).toMatchObject({ imported: 3 });
    const startedAt = performance.now();
    const refused = await sendItems(owner, file(400_000, 5_000), '?dryRun=true');
    expect(errorOf(refused)).toEqual(['invalid_file', '/file too_many_columns']);
    expect(performance.now() - startedAt).toBeLessThan(500);
  });

  it('refuses a few cards above very many empty lines, and the document says how many that are', async () => {
    const { owner } = await addSeller();
    const file = (lines: number) =>
      `Sport,Brand,Year,Set,Player\nGolf,Upper Deck,2001,Golf,Tiger${'\n,,,,'.repeat(lines - 2)}`;
    expect((await sendItems(owner, file(20_000))).json()).toMatchObject({ imported: 1 });
    const refused = await sendItems(owner, file(20_001));
    expect(errorOf(refused)).toEqual(['invalid_file', '/file too_many_rows']);
    const { paths } = JSON.parse(JSON.stringify(api.app.swagger())) as {
      paths: Record<string, { post: { description: string } }>;
    };
    for (const path of ['/v1/items/import', '/v1/admin/cards/import']) {
      expect(paths[path]?.post.description).toContain('more than 20000 lines with the empty ones');
    }
  });

  it('takes 100 items at once, all private, and a free seller still cannot publish a 51st', async () => {
    const { owner, sellerId } = await addSeller();
    const lines = Array.from(
      { length: 100 },
      (_, index) =>
        `Baseball,Topps,2024,Series 1,${index + 1},Player ${index + 1},,,PSA,GEM MT 10,${90_000_000 + index},"$1,234.50",800,`,
    );
    const response = await sendItems(owner, [HEADER, ...lines].join('\r\n'));
    expect(response.json()).toEqual({
      imported: 100,
      encoding: 'utf-8',
      ignoredColumns: [],
      skippedRows: 0,
      warnings: [],
    });
    const first = await api.call(owner, 'GET', '/v1/items?limit=100');
    const page = first.json<{
      items: { id: string; visibility: string; createdAt: string; card: { player: string } }[];
    }>();
    // In the order of the file, also for a phone, which sorts them once more by their times.
    expect(page.items.map((item) => item.card.player)).toEqual(
      lines.map((_, index) => `Player ${index + 1}`),
    );
    expect(new Set(page.items.map((item) => item.createdAt)).size).toBe(100);
    expect(new Set(page.items.map((item) => item.visibility))).toEqual(new Set(['private']));
    expect(page.items[0]).toMatchObject({
      slab: { grader: 'PSA', certNumber: '90000000', grade: '10' },
      priceCents: 123_450,
      costCents: 80_000,
    });

    const itemIds = page.items.map((item) => item.id);
    const published = await api.call(owner, 'POST', '/v1/items/bulk', {
      itemIds,
      visibility: 'next_show',
    });
    const result = published.json<{ done: string[]; refused: { reason: string }[] }>();
    expect(result.done).toEqual(itemIds.slice(0, 50));
    expect(result.refused.map((one) => one.reason)).toEqual(
      Array.from({ length: 50 }, () => 'plan_limit'),
    );
    const log = await api.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, sellerId), eq(auditLog.action, 'seller.items_imported')));
    expect(log).toMatchObject([{ actorId: owner.id, after: { itemCount: 100 } }]);
  });

  it('reads what other programs export', async () => {
    const { owner } = await addSeller();
    // CollX has the player in "name" and the grade in "condition". There is no certificate number.
    const collx = [
      'category,number,name,year,brand,set,condition,purchase_price,asking_price,quantity',
      'Baseball,27,Mike Trout,2012,Topps,Update,PSA 9,10.00,25.5,1',
      'baseball cards,99,Aaron Judge,2017,Topps,Update,RAW,,,2',
      'Baseball,1,Sold Already,2017,Topps,Update,RAW,,,0',
    ].join('\n');
    expect((await sendItems(owner, collx)).json()).toMatchObject({ imported: 3 });
    const list = await api.call(owner, 'GET', '/v1/items');
    expect(list.json()).toMatchObject({
      items: [
        {
          card: { player: 'Mike Trout' },
          slab: { grader: 'PSA', certNumber: null, grade: '9' },
          priceCents: 2_550,
          costCents: 1_000,
        },
        { card: { player: 'Aaron Judge' }, slab: null, priceCents: null },
        { card: { player: 'Aaron Judge' } },
      ],
    });
    // Without the number of the certificate nobody can check the slab.
    const { id } = list.json<{ items: [{ id: string }] }>().items[0];
    const publish = await api.call(owner, 'PATCH', `/v1/items/${id}`, {
      version: 1,
      visibility: 'teaser',
    });
    expect(errorOf(publish)).toEqual(['not_identified']);
  });

  it('takes sealed boxes and slabs without a card', async () => {
    const { owner } = await addSeller();
    const file = [
      'Sport\tBrand\tYear\tProduct\tBox Type\tUPC\tGrader\tCert\tQty\tShips',
      // The zero in front of the UPC is lost, as in every spreadsheet.
      'hockey\tUpper Deck\t2023-24\tSeries 1\tHobby Box\t53334147002\t\t\t3\tno',
      '\t\t\t\t\t\tPSA\t84512277\t\t',
    ].join('\n');
    const response = await sendItems(owner, file);
    expect(response.json()).toMatchObject({
      imported: 4,
      warnings: [{ row: 2, column: 'upc', issue: 'zero_restored' }],
    });
    const list = await api.call(owner, 'GET', '/v1/items');
    expect(list.json()).toMatchObject({
      items: [
        { sealedProduct: { upc: '00053334147002', boxType: 'hobby_box' }, ships: false },
        {},
        {},
        { card: null, slab: { certNumber: '84512277' }, ships: true },
      ],
    });
  });

  it('imports nothing when one row is wrong, and names every cell', async () => {
    const { owner, sellerId } = await addSeller();
    const file = [
      HEADER,
      'Baseball,Topps,2024,Series 1,1,Good Row,,,,,,1,,',
      'Pokemon,Topps,23-24,Series 1,2,,,Dec-99,PSA,9.5,1.23E+07,1.234,-5,',
      'Baseball,Topps,2024,Series 1,3,Two Copies,,,PSA,9,84512277,,,2',
    ].join('\n');
    const response = await sendItems(owner, file);
    expect(response.statusCode).toBe(400);
    expect(errorOf(response)).toEqual([
      'invalid_rows',
      '/rows/3/priceCents not_an_amount',
      '/rows/3/costCents not_an_amount',
      '/rows/3/card/sport invalid_value',
      '/rows/3/card/player required',
      '/rows/4/quantity one_copy_only',
    ]);
    expect(await countItems(sellerId)).toBe(0);
    expect(await api.db.$count(cards, eq(cards.player, 'Good Row'))).toBe(0);
  });

  it('uses the rules of the form for the rest', async () => {
    const { owner } = await addSeller();
    const file = `${HEADER}\nBaseball,Topps,23-24,Series 1,2,A,,Dec-99,PSA,9.5,1.23E+07,,,`;
    expect(errorOf(await sendItems(owner, file))).toEqual([
      'invalid_rows',
      '/rows/2/serial not_a_serial',
      '/rows/2/slab/certNumber not_a_cert',
      '/rows/2/slab/grade not_a_grade',
      '/rows/2/card/year not_a_year',
    ]);
  });

  it('asks about another player under the same number, in the catalog and in the file', async () => {
    const { owner } = await addSeller();
    const cardId = await api.addCard({
      identityKey: 'baseball|1954|bowman|bowman||66||',
      player: 'Ted Williams',
    });
    const file = 'Sport,Brand,Year,Set,Card #,Player\nBaseball,Bowman,1954,Bowman,66,Jim Piersall';
    expect(errorOf(await sendItems(owner, file))).toEqual([
      'invalid_rows',
      '/rows/2/card/player other_player',
      `/rows/2/cardId ${cardId}`,
    ]);
    const inFile =
      'Sport,Brand,Year,Set,Card #,Player\nBaseball,Bowman,1955,Bowman,1,One\nBaseball,Bowman,1955,Bowman,1,Two';
    const answer = await sendItems(owner, inFile);
    expect(errorOf(answer)).toEqual(['invalid_rows', '/rows/3/card/player other_player']);
    expect(answer.body).toContain('One (row 2)');
    // The answer to the question can be written into the file.
    const byId = `Card ID,Price\n${cardId},5`;
    expect((await sendItems(owner, byId)).statusCode).toBe(200);
    const hidden = `Card ID\n${await api.addCard({ sellerId: (await addSeller()).sellerId })}`;
    expect(errorOf(await sendItems(owner, hidden))).toEqual([
      'invalid_rows',
      '/rows/2/cardId not_found',
    ]);
  });

  it('does not double the inventory when the button is clicked twice', async () => {
    const { owner, sellerId } = await addSeller();
    const file = 'Sport,Brand,Year,Set,Card #,Player\nGolf,Upper Deck,2001,Golf,1,Tiger Woods';
    const clicks = await Promise.all([sendItems(owner, file), sendItems(owner, file)]);
    expect(clicks.map((one) => one.statusCode).toSorted((a, b) => a - b)).toEqual([200, 409]);
    expect(await countItems(sellerId)).toBe(1);
    expect((await sendItems(owner, file, '?repeat=true')).statusCode).toBe(200);
    expect(await countItems(sellerId)).toBe(2);
    // Someone else can have the same file.
    expect((await sendItems((await addSeller()).owner, file)).statusCode).toBe(200);
  });

  it('can try a file without importing it', async () => {
    const { owner, sellerId } = await addSeller();
    const file = 'Brand,Year,Set,Card #,Player\nTopps,2001,Tried Out,10-Oct,Somebody';
    const tried = await sendItems(owner, file, '?dryRun=true&sport=baseball');
    expect(tried.json()).toMatchObject({
      imported: 1,
      warnings: [{ row: 2, column: 'cardNumber', issue: 'looks_like_a_date' }],
    });
    expect(await countItems(sellerId)).toBe(0);
    expect(await api.db.$count(cards, eq(cards.setName, 'Tried Out'))).toBe(0);
    expect((await sendItems(owner, file, '?sport=baseball')).statusCode).toBe(200);
  });

  it('lets staff import, but not what things cost', async () => {
    const { owner, sellerId } = await addSeller();
    await api.db
      .update(sellerAccounts)
      .set({ plan: 'team' })
      .where(eq(sellerAccounts.id, sellerId));
    const staff = await api.addPerson();
    await api.addStaff(sellerId, staff);
    const header = 'Sport,Brand,Year,Set,Player,Cost';
    expect(errorOf(await sendItems(staff, `${header}\nGolf,Upper Deck,2001,Golf,A,5`))).toEqual([
      'owner_only',
    ]);
    expect((await sendItems(staff, `${header}\nGolf,Upper Deck,2001,Golf,A,`)).statusCode).toBe(
      200,
    );
    expect(owner.id).not.toBe(staff.id);
  });

  it('reads what sellers write in their lists', async () => {
    const { owner } = await addSeller();
    // The real columns of Card Ladder, with a brand added.
    const file = [
      'Date Purchased,Quantity,Card,Subject,Brand,Year,Set,Variation,Number,Category,Condition,Investment,Graded Cert #',
      '1/2/2025,1,x,Mike Trout,Topps,2011,2011 Topps Update,Base,US175,Baseball,PSA 10,100,84512277',
      '1/2/2025,1,x,Mike Trout,Topps,2011,Update,N/A,US175,Baseball,Graded PSA-9,100,',
      '1/2/2025,1,x,Mike Trout,Topps,2011,Topps Update,,US175,Baseball,NM-MT+,100,',
    ].join('\n');
    const response = await sendItems(owner, file);
    expect(response.json()).toMatchObject({
      imported: 3,
      ignoredColumns: ['Date Purchased', 'Card'],
      warnings: [],
    });
    const list = await api.call(owner, 'GET', '/v1/items');
    const found = list.json<{ items: { card: { id: string; setName: string }; slab: unknown }[] }>()
      .items;
    expect(new Set(found.map((item) => item.card.id)).size).toBe(1); // one card in three spellings
    expect(found[0]?.card.setName).toBe('Update');
    expect(found.map((item) => item.slab)).toMatchObject([
      { grader: 'PSA', grade: '10', certNumber: '84512277' },
      { grader: 'PSA', grade: '9', certNumber: null },
      null,
    ]);
  });

  it.each<[string, string, string, string]>([
    ['a grader that we do not know', 'Condition', 'HGA 10', '/condition unknown_grader'],
    ['a grade that we cannot read', 'Condition', 'BGS 10', '/slab/grade not_a_grade'],
    ['a formula that failed', 'Card #', '#N/A', '/cardNumber formula_error'],
    ['two copies of a numbered one', 'Serial', '1/1', '/quantity one_copy_only'],
    ['more copies than there are', 'Print Run', '1', '/quantity more_than_print_run'],
    ['a serial number as card number', '#', '12/99', '/cardNumber looks_like_a_serial'],
    ['only that there is a parallel', 'Refractor', 'Yes', '/parallel needs_a_name'],
    ['a very long cell', 'Condition', 'x'.repeat(201), '/condition too_big'],
    ['a word that is not yes or no', 'Autograph', 'maybe', '/card/isAutograph invalid_type'],
    ['a year in the column for rookies', 'Rookie', '2001', '/card/isRookie invalid_type'],
  ])('refuses %s', async (_, column, cell, problem) => {
    const { owner } = await addSeller();
    const file = `Sport,Brand,Year,Set,Player,Qty,${column}\nGolf,Upper Deck,2001,Golf,A,2,${cell}`;
    expect(errorOf(await sendItems(owner, file))).toEqual(['invalid_rows', `/rows/2${problem}`]);
  });

  it.each<[string, string, object]>([
    ['Price', 'Ask me', { priceCents: null }],
    ['Grade', 'PSA10', { slab: { grader: 'PSA', grade: '10' } }],
    ['Grader', 'Raw', { slab: null }],
    ['Condition', 'Not graded', { slab: null }],
    ['Refractor', 'No', { card: { parallel: '' } }],
    ['Shipping', '0', { ships: true }], // what shipping costs, not whether
    ['Print Run', 'SN350', { serial: '/350' }],
    ['Card #', '150.0', { card: { cardNumber: '150' } }],
    ['Card #', 'WSCA-RC', { card: { isAutograph: null, isRookie: null } }], // Roger Clemens
    ['Autograph', 'Yes', { card: { isAutograph: true, isRookie: null } }],
    ['Auto', 'AU', { card: { isAutograph: true, isRookie: null } }],
    ['C:Autographed', 'No', { card: { isAutograph: false, isRookie: null } }], // eBay
    ['Rookie', 'n', { card: { isAutograph: null, isRookie: false } }],
    ['RC', 'rc', { card: { isAutograph: null, isRookie: true } }],
    ['flags', '"RC, SN999"', { card: { isAutograph: null, isRookie: true } }], // CollX
    ['flags', '"AU,RC"', { card: { isAutograph: true, isRookie: true } }],
    ['flags', '"MEM, SN25, AUX, X-RC"', { card: { isAutograph: null, isRookie: null } }],
  ])('understands %s %s', async (column, cell, expected) => {
    const { owner } = await addSeller();
    const file = `Sport,Brand,Year,Set,Player,${column}\nGolf,Upper Deck,2001,Golf,A,${cell}`;
    expect((await sendItems(owner, file)).statusCode).toBe(200);
    const list = await api.call(owner, 'GET', '/v1/items');
    expect(list.json()).toMatchObject({ items: [expected] });
  });

  it('reads the condition also when the columns for grader and grade are there', async () => {
    const { owner } = await addSeller();
    const file = [
      'Sport,Brand,Year,Set,Player,Grader,Grade,Cert #,Condition',
      'Golf,Upper Deck,2001,Golf,A,N/A,None,,PSA 10',
      'Golf,Upper Deck,2001,Golf,A,PSA,,45678901,Gem Mint 10',
      'Golf,Upper Deck,2001,Golf,A,PSA,,45678902,has 2 marks',
      'Golf,Upper Deck,2001,Golf,A,,,,KSA 8.5',
      'Golf,Upper Deck,2001,Golf,A,,,,Near mint',
    ].join('\n');
    const maybe = (row: number) => ({ row, column: 'condition', issue: 'maybe_graded' });
    expect((await sendItems(owner, file)).json()).toMatchObject({ warnings: [maybe(4), maybe(5)] });
    const list = await api.call(owner, 'GET', '/v1/items');
    expect(
      list
        .json<{ items: { slab: { grade: string } | null }[] }>()
        .items.map((item) => item.slab?.grade),
    ).toEqual(['10', '10', null, undefined, undefined]);
  });

  it('names two columns that contradict each other, and imports nothing', async () => {
    const { owner, sellerId } = await addSeller();
    const file = [
      'Sport,Brand,Year,Set,Card #,Player,Autograph,Rookie,Flags',
      'Golf,Upper Deck,2001,Flags,1,A,yes,yes,"RC, AU"',
      'Golf,Upper Deck,2001,Flags,2,B,no,,AU',
      'Golf,Upper Deck,2001,Flags,3,C,no,no,RC',
      'Golf,Upper Deck,2001,Flags,4,D,no,no,SN99', // nothing in Flags means "no"
    ].join('\n');
    expect(errorOf(await sendItems(owner, file))).toEqual([
      'invalid_rows',
      '/rows/3/autograph contradicts_flags',
      '/rows/4/rookie contradicts_flags',
    ]);
    expect(await countItems(sellerId)).toBe(0);
    expect(await api.db.$count(cards, eq(cards.setName, 'Flags'))).toBe(0);
  });

  it('takes what one of several rows says about a card, but not yes and no', async () => {
    const { owner } = await addSeller();
    const header = 'Sport,Brand,Year,Set,Card #,Player,Autograph,Rookie';
    const row = (flags: string) => `Golf,Upper Deck,2001,Several,1,A,${flags}`;
    const refused = await sendItems(owner, [header, row(','), row('yes,'), row('no,')].join('\n'));
    expect(errorOf(refused)).toEqual(['invalid_rows', '/rows/4/card/isAutograph contradicts_row']);
    expect(refused.body).toContain('yes (same card as row 2)');
    const file = [header, row(','), row('yes,'), row(',no'), row(',')].join('\n');
    expect((await sendItems(owner, file)).statusCode).toBe(200);
    const list = await api.call(owner, 'GET', '/v1/items');
    const card = { isAutograph: true, isRookie: false };
    expect(list.json()).toMatchObject({ items: [{ card }, { card }, { card }, { card }] });
  });

  it('only warns when a name sounds like an autograph or a rookie card', async () => {
    const { owner } = await addSeller();
    const file = [
      'Sport,Brand,Year,Set,Card #,Player,Insert,Variation,Parallel,Autograph,Rookie',
      'Golf,Upper Deck,2001,Names,1,A,Facsimile Autographs,,,,',
      'Golf,Upper Deck,2001,Names,2,A,Super Rookies,,Gold Signature,,',
      'Golf,Upper Deck,2001,Names,CO26-RC,A,AutoFocus,Fanatics Authentics,,,',
      'Golf,Upper Deck,2001,Names,4,A,Rookie Autos,,,yes,no',
      'Golf,Upper Deck,2001,Names,5,A,Rookie Autos,,,,yes',
    ].join('\n');
    const maybe = (row: number, column: string, issue: string) => ({ row, column, issue });
    expect((await sendItems(owner, file)).json()).toMatchObject({
      imported: 5,
      warnings: [
        maybe(2, 'insert', 'maybe_autograph'),
        maybe(3, 'parallel', 'maybe_autograph'),
        maybe(3, 'insert', 'maybe_rookie'),
        maybe(6, 'insert', 'maybe_autograph'),
      ],
    });
    const list = await api.call(owner, 'GET', '/v1/items');
    const { items: found } = list.json<{
      items: { card: { isAutograph: boolean | null; isRookie: boolean | null } }[];
    }>();
    expect(found.map(({ card }) => [card.isAutograph, card.isRookie])).toEqual([
      [null, null],
      [null, null],
      [null, null],
      [true, false],
      [null, true],
    ]);
  });

  it('does not take a slab for a card because a column says that it is no autograph', async () => {
    const { owner } = await addSeller();
    const file = 'Grader,Cert,Autograph,Rookie\nPSA,84512277,no,no';
    expect((await sendItems(owner, file)).statusCode).toBe(200);
    const list = await api.call(owner, 'GET', '/v1/items');
    expect(list.json()).toMatchObject({ items: [{ card: null }] });
  });

  it('does not change what the catalog or the seller has already', async () => {
    const [{ owner }, other] = [await addSeller(), await addSeller()];
    const file = (flags: string) =>
      `Sport,Brand,Year,Set,Card #,Player,Autograph,Rookie\nGolf,Topps,2001,Kept,1,A,${flags}`;
    await sendItems(owner, file('yes,'));
    const list = async (who: Person) =>
      (await api.call(who, 'GET', '/v1/items')).json<{
        items: { id: string; card: object }[];
      }>().items;
    const card = { isAutograph: true, isRookie: null };
    const [item] = await list(owner);
    await api.call(owner, 'PATCH', `/v1/items/${item?.id}`, { version: 1, visibility: 'teaser' });
    for (const who of [owner, other.owner]) {
      expect((await sendItems(who, file('no,yes'))).json()).toMatchObject({ warnings: [] });
      for (const one of await list(who)) expect(one.card).toMatchObject(card);
    }
  });

  it('warns when the id in a row is that of another card', async () => {
    const { owner } = await addSeller();
    const cardId = await api.addCard({ cardNumber: '77', player: 'Mike Trout' });
    const header = 'Card ID,Sport,Brand,Year,Set,Card #,Player';
    const file = [
      header,
      `${cardId},Baseball,Topps,2024,Chrome,77,Somebody Else`, // the id answers who it is
      `${cardId},Baseball,Topps,2024,Chrome,99,Derek Jeter`,
    ].join('\n');
    expect((await sendItems(owner, file)).json()).toMatchObject({
      warnings: [
        {
          row: 3,
          column: 'cardId',
          issue: 'id_of_another_card',
          known: '2024 Topps Chrome #77 Mike Trout (base)',
        },
      ],
    });
  });

  it('warns when the id in a row is that of another box', async () => {
    const { owner } = await addSeller();
    const header = 'Sealed Product ID,Sport,Brand,Year,Product,Box Type,UPC';
    const box = 'Baseball,Topps,2024,Series 1,Pack,887521124374';
    expect((await sendItems(owner, `${header}\n,${box}`)).statusCode).toBe(200);
    const list = await api.call(owner, 'GET', '/v1/items');
    const [item] = list.json<{ items: { sealedProduct: { id: string } }[] }>().items;
    const id = item?.sealedProduct.id;
    const file = `${header}\n${id},${box}\n${id},Baseball,Topps,2024,Dynasty,Hobby,887521124350`;
    expect((await sendItems(owner, file)).json()).toMatchObject({
      warnings: [
        {
          row: 3,
          column: 'sealedProductId',
          issue: 'id_of_another_box',
          known: '2024 Topps Series 1 (pack)',
        },
      ],
    });
  });

  it('refuses two boxes under one barcode, and what does not belong to a box', async () => {
    const { owner } = await addSeller();
    const file = [
      'Sport,Brand,Year,Product,Box Type,UPC,Parallel',
      'Baseball,Topps,2024,Series 1 Hobby,Hobby,887521124459,',
      'Baseball,Topps,2024,Dynasty Hobby,Hobby,887521124459,N/A',
      'Baseball,Topps,2024,Prizm,Blaster,,Pink Ice',
    ].join('\n');
    const response = await sendItems(owner, file);
    expect(errorOf(response).toSorted()).toEqual([
      '/rows/3/sealedProduct/upc other_product',
      '/rows/4/parallel only_for_cards',
      'invalid_rows',
    ]);
    expect(response.body).toContain('2024 Topps Series 1 Hobby (hobby_box) (row 2)');
  });

  it('is not held up by cells that are made to be slow', async () => {
    const { owner } = await addSeller();
    const [spaces, mint] = [`"PSA${' '.repeat(100_000)}\nx\ny"`, 'mint '.repeat(20_000)];
    const start = performance.now();
    for (const column of ['Condition', 'Grade', 'Price', 'Serial', 'Card #', 'Set', 'Product']) {
      for (const cell of [spaces, mint]) {
        const file = `Sport,Brand,Year,Player,${column}\nGolf,Upper Deck,2001,A,${cell}`;
        expect((await sendItems(owner, file)).statusCode).toBe(400);
      }
    }
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it('knows a box by its barcode, and says when the catalog has another name for it', async () => {
    const seller = await addSeller();
    const header = 'Sport,Brand,Year,Set,Product,Box Type,UPC';
    const row = (year: string, set: string) =>
      `Baseball,Topps,${year},${set},Hobby Box,Hobby,887521124398`;
    const first = await sendItems(seller.owner, `${header}\n${row('2024', 'Series 1')}`);
    expect(first.json()).toMatchObject({ warnings: [] });
    const list = await api.call(seller.owner, 'GET', '/v1/items');
    const [item] = list.json<{
      items: { id: string; sealedProduct: { id: string; name: string } }[];
    }>().items;
    expect(item?.sealedProduct.name).toBe('Series 1 Hobby Box');
    await api.call(seller.owner, 'PATCH', `/v1/items/${item?.id}`, {
      version: 1,
      visibility: 'teaser',
    });

    const { owner } = await addSeller();
    const second = await sendItems(owner, `${header}\n${row('2024', 'Series One')}`);
    expect(second.json()).toMatchObject({
      warnings: [
        {
          row: 2,
          column: 'product',
          issue: 'known_by_another_name',
          known: '2024 Topps Series 1 Hobby Box (hobby_box)',
        },
      ],
    });
    const wrong = await sendItems(owner, `${header}\n${row('2023', 'Series 1')}`);
    expect(errorOf(wrong)).toEqual([
      'invalid_rows',
      '/rows/2/sealedProduct/upc other_product',
      `/rows/2/sealedProductId ${item?.sealedProduct.id}`,
    ]);
    // The answer to the question can be written into the file.
    const byId = `Sealed Product ID\n${item?.sealedProduct.id}`;
    expect((await sendItems(owner, byId)).statusCode).toBe(200);
  });

  it('does not wait for someone who is about to use a card that nobody uses any more', async () => {
    const identityKey = 'golf|2004|upperdeck|unused||1||';
    await api.addCard({ identityKey, player: 'Same', source: 'seller' });
    const { owner } = await addSeller();
    const answer = await api.db.transaction(async (tx) => {
      await tx.select().from(cards).where(eq(cards.identityKey, identityKey)).for('key share');
      const waited = new Promise<'waited'>((resolve) => setTimeout(resolve, 3_000, 'waited'));
      const file = 'Sport,Brand,Year,Set,Card #,Player\nGolf,Upper Deck,2004,Unused,1,Same';
      const sent = sendItems(owner, file).then((response) => response.statusCode);
      return Promise.race([sent, waited]);
    });
    expect(answer).toBe(200);
  });

  it('does not read the whole catalog for each row, also when it was tiny a moment ago', async () => {
    const small = await startTestApi(inject('databaseServerUrl'));
    const owner = await small.addPerson();
    await small.addSeller(owner);
    const add = async (cardNumber: string) => {
      const card = { sport: 'golf', brand: 'Topps', year: '2024', setName: 'Tiny', cardNumber };
      const body = { card: { ...card, player: 'P' } };
      expect((await small.call(owner, 'POST', '/v1/items', body)).statusCode).toBe(201);
    };
    // Statistics of a tiny table, and then enough items for Postgres to remember how it looks for a card.
    await add('1');
    await small.db.execute(sql`analyze app.cards`);
    for (let number = 2; number < 12; number += 1) await add(String(number));
    const lines = Array.from({ length: 1_500 }, (_, n) => `Golf,Topps,2024,Large,${n},P`);
    const file = ['Sport,Brand,Year,Set,Card #,Player', ...lines].join('\n');
    expect((await small.call(owner, 'POST', '/v1/items/import', file)).statusCode).toBe(200);
    const read = await vi.waitFor(
      async () => {
        const { rows } = await small.db.execute<{ added: string; read: string }>(sql`
          select sum(n_tup_ins) as added, sum(seq_tup_read) as read
          from pg_stat_user_tables where schemaname = 'app' and relname = 'cards'`);
        if (Number(rows[0]?.added) < 1_500) throw new Error('Not counted yet');
        return Number(rows[0]?.read);
      },
      { timeout: 15_000, interval: 300 },
    );
    expect(read).toBeLessThan(100_000); // and not 1,500 x 1,500
    await small.close();
  });

  it('refuses what is not CSV, and what is too large', async () => {
    const { owner } = await addSeller();
    const json = await api.call(owner, 'POST', '/v1/items/import', {});
    expect(json.statusCode).toBe(415);
    expect((await sendItems(owner, 'x'.repeat(2 * 1024 * 1024 + 1))).statusCode).toBe(413);
    const many = `Sport,Brand,Year,Set,Player,Qty\nGolf,Upper Deck,2001,Golf,A,5001`;
    expect(errorOf(await sendItems(owner, many))).toEqual(['invalid_rows', '/file too_many_items']);
    const elsewhere = await api.call(owner, 'POST', '/v1/items', 'a,b');
    expect(elsewhere.statusCode).toBe(415);
  });
});

describe('importing a checklist', () => {
  const importCards = async (file: string) => {
    const admin = await api.addPerson({}, { isAdmin: true });
    return api.call(admin, 'POST', '/v1/admin/cards/import?source=Test%20list', file);
  };
  const HEAD = 'Sport,Brand,Year,Set,Insert,Card #,Player';

  it('adds cards for everyone, and joins the players of one card', async () => {
    const file = `${HEAD}\nFootball,Topps,2026,Chrome,Duals,D-1,Tom Brady\nFootball,Topps,2026,Chrome,Duals,D-1,Drake Maye\nFootball,Topps,2026,Chrome,,1,Drake Maye`;
    expect((await importCards(file)).json()).toMatchObject({
      added: 2,
      confirmed: 0,
      conflicts: [],
      joined: [{ row: 3, withRow: 2 }],
    });
    const found = await api.call(undefined, 'GET', '/v1/cards?sport=football&player=brady');
    expect(found.json()).toMatchObject({
      cards: [{ player: 'Tom Brady / Drake Maye', insertName: 'Duals', source: 'Test list' }],
    });
    const log = await api.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'catalog.cards_imported'));
    expect(log).toMatchObject([{ after: { source: 'Test list', added: 2 } }]);
    // A second time changes nothing.
    expect((await importCards(file)).json()).toMatchObject({ added: 0, confirmed: 0 });
  });

  it('takes over what a seller typed in, but never changes who is on a card', async () => {
    const { owner } = await addSeller();
    const typed = [
      'Sport,Brand,Year,Set,Card #,Player,CMP',
      'tennis,topps,2003,NETPRO,1,serena williams,CMP071002',
      'tennis,topps,2003,NETPRO,2,Wrong Person,',
    ];
    await sendItems(owner, typed.join('\n'));
    const list = await api.call(owner, 'GET', '/v1/items');
    const own = list.json<{ items: { id: string; card: { id: string } }[] }>().items;
    const itemIds = own.map((item) => item.id);
    await api.call(owner, 'POST', '/v1/items/bulk', { itemIds, visibility: 'teaser' });

    const file = `${HEAD}\nTennis,Topps,2003,NetPro,,2,Roger Federer\nTennis,Topps,2003,NetPro,,1,Serena Williams`;
    const response = await importCards(file);
    const wrong = own[1]?.card.id;
    expect(response.json()).toMatchObject({
      added: 1,
      confirmed: 1,
      conflicts: [{ row: 2, cardId: wrong }],
    });
    const found = await api.call(undefined, 'GET', '/v1/cards?sport=tennis&setName=netpro');
    const players = found.json<{
      cards: { id: string; player: string; makerCode: string | null }[];
    }>().cards;
    expect(players.map((card) => card.player).toSorted()).toEqual([
      'Roger Federer',
      'Serena Williams',
      'Wrong Person', // the item of the seller keeps what it is
    ]);
    expect(players.find((card) => card.player === 'Serena Williams')?.makerCode).toBe('CMP071002');
    // The form of that item can still be saved as it shows.
    const same = {
      sport: 'tennis',
      brand: 'topps',
      year: '2003',
      setName: 'NETPRO',
      cardNumber: '2',
    };
    const saved = await api.call(owner, 'PATCH', `/v1/items/${own[1]?.id}`, {
      version: 2,
      priceCents: 100,
      card: { ...same, player: 'Wrong Person' },
    });
    expect(saved.json()).toMatchObject({ priceCents: 100, card: { player: 'Wrong Person' } });
    // From now on the number is that of the list.
    const other = await sendItems(
      (await addSeller()).owner,
      `${HEAD}\nTennis,Topps,2003,NetPro,,2,Roger Federer`,
    );
    expect(other.statusCode).toBe(200);
  });

  describe('that says which cards are autographs and rookie cards', () => {
    const FLAGGED = 'Sport,Brand,Year,Set,Card #,Player,Auto,Rookie';
    const list = (setName: string, ...rows: string[]) =>
      [FLAGGED, ...rows.map((row) => `Boxing,Topps,2024,${setName},${row}`)].join('\n');
    const flagsIn = async (setName: string) => {
      const rows = await api.db
        .select()
        .from(cards)
        .where(eq(cards.setName, setName))
        .orderBy(cards.cardNumber);
      return rows.map((card) => [card.cardNumber, card.isAutograph, card.isRookie]);
    };

    it('changes the cards that the catalog has, but not where a cell is empty', async () => {
      const first = list('Lists', '1,A,yes,no', '2,B,,', '3,C,no,yes');
      expect((await importCards(first)).json()).toMatchObject({ added: 3, updated: 0 });
      expect(await flagsIn('Lists')).toEqual([
        ['1', true, false],
        ['2', null, null],
        ['3', false, true],
      ]);
      const second = list('Lists', '1,A,,yes', '2,B,no,yes', '3,C,,', '4,D,yes,');
      expect((await importCards(second)).json()).toMatchObject({ added: 1, updated: 2 });
      const expected = [
        ['1', true, true],
        ['2', false, true],
        ['3', false, true],
        ['4', true, null],
      ];
      expect(await flagsIn('Lists')).toEqual(expected);
      expect((await importCards(second)).json()).toMatchObject({ added: 0, updated: 0 });
      // With another player under a number, a person has to look first.
      const strange = await importCards(list('Lists', '1,Somebody Else,no,no'));
      expect(strange.json()).toMatchObject({ updated: 0, conflicts: [{ row: 2 }] });
      expect(await flagsIn('Lists')).toEqual(expected);
    });

    it('gives each card its own values when a list changes many', async () => {
      const names = ['1,A', '2,B', '3,C', '4,D', '5,E', '6,F'];
      await importCards(list('Many', ...names.map((name) => `${name},,`)));
      const says = ['yes,yes', 'yes,no', 'yes,', 'no,yes', ',yes', 'yes,no'];
      const second = list('Many', ...names.map((name, index) => `${name},${says[index]}`));
      expect((await importCards(second)).json()).toMatchObject({ added: 0, updated: 6 });
      expect(await flagsIn('Many')).toEqual([
        ['1', true, true],
        ['2', true, false],
        ['3', true, null],
        ['4', false, true],
        ['5', null, true],
        ['6', true, false],
      ]);
    });

    it('reads the column Flags too', async () => {
      const file = `${HEAD},Flags\nBoxing,Topps,2024,Marks,,1,A,"RC, AU"\nBoxing,Topps,2024,Marks,,2,B,SN99`;
      expect((await importCards(file)).json()).toMatchObject({ added: 2, ignoredColumns: [] });
      expect(await flagsIn('Marks')).toEqual([
        ['1', true, true],
        ['2', null, null],
      ]);
    });

    it('wins over what a seller typed in, but not where a cell is empty', async () => {
      const { owner } = await addSeller();
      await sendItems(owner, list('Typed', '1,A,yes,yes', '2,B,yes,no'));
      const own = await api.call(owner, 'GET', '/v1/items');
      const items_ = own.json<{ items: { id: string }[] }>().items;
      const itemIds = items_.map((item) => item.id);
      await api.call(owner, 'POST', '/v1/items/bulk', { itemIds, visibility: 'teaser' });
      const response = await importCards(list('Typed', '1,A,no,', '2,B,,yes'));
      expect(response.json()).toMatchObject({ added: 0, confirmed: 2, updated: 0 });
      const expected = [
        ['1', false, true],
        ['2', true, true],
      ];
      expect(await flagsIn('Typed')).toEqual(expected);
      // From now on it is not theirs to correct.
      const card = { sport: 'boxing', brand: 'Topps', year: '2024', setName: 'Typed' };
      const late = await api.call(owner, 'PATCH', `/v1/items/${itemIds[0]}`, {
        version: 2,
        card: { ...card, cardNumber: '1', player: 'A', isAutograph: true, isRookie: null },
      });
      expect(late.statusCode).toBe(200);
      expect(await flagsIn('Typed')).toEqual(expected);
    });

    it('takes a card with several players for a rookie card when one of them is one', async () => {
      const file = list('Duals', '1,A,yes,no', '1,B,yes,yes', '1,A,yes,no', '2,C,,', '2,D,,yes');
      expect((await importCards(file)).json()).toMatchObject({ added: 2 });
      expect(await flagsIn('Duals')).toEqual([
        ['1', true, true],
        ['2', null, true],
      ]);
      const twice = await importCards(list('Twice', '1,A,yes,', '1,A,no,'));
      expect(errorOf(twice)).toEqual(['invalid_rows', '/rows/3/card/isAutograph contradicts_row']);
    });

    it('takes a card with several players for a "no" only when every row says so', async () => {
      const partly = ['1,A,no,', '1,B,,no', '2,C,,no', '2,D,no,', '3,E,no,no', '3,F,no,no'];
      await importCards(list('Partly', ...partly));
      expect(await flagsIn('Partly')).toEqual([
        ['1', null, null],
        ['2', null, null],
        ['3', false, false],
      ]);
      await importCards(list('Partly', '1,A / B,yes,yes', '2,C / D,yes,yes'));
      expect((await importCards(list('Partly', ...partly))).json()).toMatchObject({ updated: 0 });
      expect(await flagsIn('Partly')).toEqual([
        ['1', true, true],
        ['2', true, true],
        ['3', false, false],
      ]);
    });

    it('changes nothing when it is refused or only tried', async () => {
      await importCards(list('Safe', '1,A,,no'));
      const wrong = await importCards(list('Safe', '1,A,yes,yes', '2,B,perhaps,'));
      expect(errorOf(wrong)).toEqual(['invalid_rows', '/rows/3/card/isAutograph invalid_type']);
      const admin = await api.addPerson({}, { isAdmin: true });
      const tried = await api.call(
        admin,
        'POST',
        '/v1/admin/cards/import?source=Test&dryRun=true',
        list('Safe', '1,A,yes,yes'),
      );
      expect(tried.json()).toMatchObject({ updated: 1 });
      expect(await flagsIn('Safe')).toEqual([['1', null, false]]);
    });
  });

  it('cannot be passed off as typed in by a seller', async () => {
    const admin = await api.addPerson({}, { isAdmin: true });
    const response = await api.call(
      admin,
      'POST',
      '/v1/admin/cards/import?source=Seller',
      `${HEAD}\n`,
    );
    expect(response.statusCode).toBe(400);
  });
});
