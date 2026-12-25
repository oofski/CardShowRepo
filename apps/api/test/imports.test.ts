import { auditLog, cards, items, sellerAccounts } from '@app/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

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
      items: { id: string; visibility: string; card: { player: string } }[];
    }>();
    // In the order of the file.
    expect(page.items.map((item) => item.card.player)).toEqual(
      lines.map((_, index) => `Player ${index + 1}`),
    );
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
    expect(errorOf(await sendItems(owner, inFile))[1]).toMatch(
      /^\/rows\/[23]\/card\/player other_player$/,
    );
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

  it('survives simultaneous imports of the same cards in another order', async () => {
    const lines = Array.from(
      { length: 300 },
      (_, index) => `Golf,Upper Deck,2003,Race,${index},P${index}`,
    );
    const header = 'Sport,Brand,Year,Set,Card #,Player';
    const files = [
      lines,
      lines.toReversed(),
      lines.toSorted(),
      [...lines.slice(150), ...lines.slice(0, 150)],
    ];
    const sellers = await Promise.all(files.map(() => addSeller()));
    const responses = await Promise.all(
      files.map((file, index) => {
        const seller = sellers[index];
        if (seller === undefined) throw new Error('No seller');
        return sendItems(seller.owner, [header, ...file].join('\n'));
      }),
    );
    expect(responses.map((one) => one.statusCode)).toEqual([200, 200, 200, 200]);
    expect(await api.db.$count(cards, eq(cards.setName, 'Race'))).toBe(300);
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
    });
    const found = await api.call(undefined, 'GET', '/v1/cards?sport=football&player=brady');
    expect(found.json()).toMatchObject({
      cards: [{ player: 'Tom Brady / Drake Maye', insertName: 'Duals', source: 'Test list' }],
    });
    // A second time changes nothing.
    expect((await importCards(file)).json()).toMatchObject({ added: 0, confirmed: 0 });
  });

  it('takes over what a seller typed in, but never changes who is on a card', async () => {
    const { owner } = await addSeller();
    const typed =
      'Sport,Brand,Year,Set,Card #,Player\ntennis,topps,2003,NETPRO,1,serena williams\ntennis,topps,2003,NETPRO,2,Wrong Person';
    await sendItems(owner, typed);
    const file = `${HEAD}\nTennis,Topps,2003,NetPro,,1,Serena Williams\nTennis,Topps,2003,NetPro,,2,Roger Federer`;
    const response = await importCards(file);
    const [wrong] = await api.db.select().from(cards).where(eq(cards.player, 'Wrong Person'));
    expect(response.json()).toMatchObject({
      added: 0,
      confirmed: 1,
      conflicts: [{ row: 3, cardId: wrong?.id }],
    });
    const list = await api.call(undefined, 'GET', '/v1/cards?sport=tennis');
    expect(list.json()).toMatchObject({
      cards: [{ player: 'Serena Williams', setName: 'NetPro' }],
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
