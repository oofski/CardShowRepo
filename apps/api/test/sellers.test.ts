import { auditLog, sellerAccounts, sellerInvites, users } from '@app/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

const errorOf = (response: Awaited<ReturnType<TestApi['call']>>) => [
  response.statusCode,
  response.json<{ error: { code: string } }>().error.code,
];
const statusesOf = (responses: { statusCode: number }[]) =>
  responses.map((response) => response.statusCode).sort((a, b) => a - b);
const suspend = (person: Person) =>
  api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, person.id));

async function addTeam(): Promise<{ owner: Person; sellerId: string }> {
  const owner = await api.addPerson();
  return { owner, sellerId: await api.addSeller(owner, { plan: 'team' }) };
}
async function invite(owner: Person, email: string | null): Promise<string> {
  const response = await api.call(owner, 'POST', '/v1/seller/invites', { email });
  expect(response.statusCode).toBe(201);
  return response.json<{ id: string }>().id;
}
const accept = (person: Person, id: string) => api.call(person, 'POST', `/v1/invites/${id}/accept`);
const remove = (owner: Person, person: Person) =>
  api.call(owner, 'DELETE', `/v1/seller/members/${person.id}`);
const auditOf = (sellerId: string) =>
  api.db
    .select({ actorId: auditLog.actorId, action: auditLog.action })
    .from(auditLog)
    .where(eq(auditLog.entityId, sellerId))
    .orderBy(auditLog.createdAt);

/** What everybody sees of the owner. */
const publicly = ({ handle }: Person, displayName = 'Test Person') => ({ handle, displayName });

describe('a seller account', () => {
  it('has the name of its owner, wherever somebody sees whom they work for', async () => {
    const [owner, other] = [await addTeam(), await addTeam()];
    const opened = await api.call(await api.addPerson(), 'POST', '/v1/seller');
    expect(opened.json()).toMatchObject({ role: 'owner', seller: { displayName: 'Test Person' } });
    const person = await api.addPerson();
    await api.addStaff(owner.sellerId, person);
    await api.addStaff(other.sellerId, person);
    const sellersOf = async (who: Person, change?: object) => {
      const answer = await api.call(who, change ? 'PATCH' : 'GET', '/v1/me', { ...change });
      return answer.json<{ sellers: { seller: unknown }[] }>().sellers.map((one) => one.seller);
    };
    expect(await sellersOf(person)).toEqual([publicly(owner.owner), publicly(other.owner)]);
    // At once, also in the answer to the change itself.
    const renamed = publicly(owner.owner, 'Lone Star Cards');
    expect(await sellersOf(owner.owner, { displayName: 'Lone Star Cards' })).toEqual([renamed]);
    expect(await sellersOf(person)).toEqual([renamed, publicly(other.owner)]);
    // Their own name is not that of the shops where they work.
    expect(await sellersOf(person, { displayName: 'Pat' })).toEqual([
      renamed,
      publicly(other.owner),
    ]);
  });

  it('starts on the free plan, one per person, also at the same moment', async () => {
    const person = await api.addPerson();
    const responses = await Promise.all(
      Array.from({ length: 4 }, () => api.call(person, 'POST', '/v1/seller')),
    );
    expect(statusesOf(responses)).toEqual([201, 409, 409, 409]);
    const me = await api.call(person, 'GET', '/v1/me');
    expect(me.json()).toMatchObject({
      sellers: [{ role: 'owner', plan: 'free', payoutsEnabled: false }],
    });
    const [{ sellerId }] = me.json<{ sellers: [{ sellerId: string }] }>().sellers;
    expect(await auditOf(sellerId)).toEqual([{ actorId: person.id, action: 'seller.opened' }]);
  });
});

describe('staff', () => {
  it('join by invite, and lose access when they are removed', async () => {
    const { owner, sellerId } = await addTeam();
    const person = await api.addPerson({ email: 'New.Staff@example.com' });
    // Capitals must not matter on either side.
    const id = await invite(owner, 'new.staff@EXAMPLE.com');

    const received = await api.call(person, 'GET', '/v1/invites');
    expect(received.json()).toMatchObject({ invites: [{ id, sellerHandle: owner.handle }] });
    const joined = await accept(person, id);
    expect(joined.json()).toEqual({
      sellerId,
      role: 'staff',
      plan: 'team',
      payoutsEnabled: false,
      seller: publicly(owner),
    });

    const members = await api.call(owner, 'GET', '/v1/seller/members');
    expect(members.json<{ members: { role: string }[] }>().members.map((m) => m.role)).toEqual([
      'owner',
      'staff',
    ]);
    expect(members.body).not.toContain('@');

    await remove(owner, person);
    expect((await api.call(person, 'GET', '/v1/me')).json()).toMatchObject({ sellers: [] });

    expect(await auditOf(sellerId)).toEqual([
      { actorId: owner.id, action: 'seller.staff_invited' },
      { actorId: person.id, action: 'seller.staff_joined' },
      { actorId: owner.id, action: 'seller.staff_removed' },
    ]);
  });

  it('cannot come back through an invite that was still open when they were removed', async () => {
    const { owner, sellerId } = await addTeam();
    const person = await api.addPerson();
    await accept(person, await invite(owner, person.email));
    const second = await invite(owner, person.email);
    const colleague = await invite(owner, 'colleague@example.com');
    expect(errorOf(await accept(person, second))).toEqual([409, 'already_member']);

    expect((await remove(owner, person)).statusCode).toBe(204);
    expect(errorOf(await accept(person, second))).toEqual([404, 'not_found']);
    expect(await auditOf(sellerId)).toContainEqual({
      actorId: owner.id,
      action: 'seller.invite_revoked',
    });
    const pending = await api.call(owner, 'GET', '/v1/seller/invites');
    expect(pending.json()).toMatchObject({ invites: [{ id: colleague }] });

    // The owner can still change their mind.
    expect((await accept(person, await invite(owner, person.email))).statusCode).toBe(200);
  });

  it('are out after a removal, also when they accept another invite at that moment', async () => {
    for (let round = 0; round < 12; round += 1) {
      const { owner, sellerId } = await addTeam();
      const person = await api.addPerson();
      await api.addStaff(sellerId, person);
      const id = await invite(owner, person.email);
      const [removed, accepted] = await Promise.all([remove(owner, person), accept(person, id)]);
      expect(removed.statusCode).toBe(204);
      expect([404, 409]).toContain(accepted.statusCode);
      expect((await api.call(person, 'GET', '/v1/me')).json()).toMatchObject({ sellers: [] });
    }
  });

  it('need a plan with staff logins, for the invite and for joining', async () => {
    const { owner, sellerId } = await addTeam();
    const person = await api.addPerson();
    const id = await invite(owner, person.email);
    await api.db
      .update(sellerAccounts)
      .set({ plan: 'free' })
      .where(eq(sellerAccounts.id, sellerId));
    expect(errorOf(await accept(person, id))).toEqual([409, 'plan_required']);
    const again = await api.call(owner, 'POST', '/v1/seller/invites', { email: 'x@example.com' });
    expect(errorOf(again)).toEqual([403, 'plan_required']);
  });

  it('cannot act for a seller whose owner is suspended', async () => {
    const { owner, sellerId } = await addTeam();
    const [staff, invited] = [await api.addPerson(), await api.addPerson()];
    await api.addStaff(sellerId, staff);
    const id = await invite(owner, invited.email);
    await suspend(owner);
    expect((await api.call(staff, 'GET', '/v1/me')).json()).toMatchObject({ sellers: [] });
    expect((await api.call(invited, 'GET', '/v1/invites')).json()).toEqual({ invites: [] });
    expect(errorOf(await accept(invited, id))).toEqual([404, 'not_found']);
  });

  it('does not let an owner remove themselves', async () => {
    const { owner } = await addTeam();
    const response = await api.call(owner, 'DELETE', `/v1/seller/members/${owner.id}`);
    expect(errorOf(response)).toEqual([404, 'not_found']);
  });
});

describe('an invite', () => {
  it('is only for the person who has confirmed the address', async () => {
    const { owner } = await addTeam();
    const id = await invite(owner, 'invited@example.com');
    const other = await api.addPerson();
    expect(errorOf(await accept(other, id))).toEqual([404, 'not_found']);

    // They claim the address, but have not confirmed it.
    other.email = 'invited@example.com';
    other.emailConfirmed = false;
    expect(errorOf(await accept(other, id))).toEqual([404, 'not_found']);
    expect((await api.call(other, 'GET', '/v1/invites')).json()).toEqual({ invites: [] });
  });

  it('is not for the former owner of an address, whose account still shows it', async () => {
    const { owner } = await addTeam();
    const person = await api.addPerson({ email: 'former@example.com' });
    const id = await invite(owner, 'former@example.com');
    person.email = 'current@example.com';
    expect(errorOf(await accept(person, id))).toEqual([404, 'not_found']);
  });

  it('ends when it is taken back, used or too old', async () => {
    const { owner, sellerId } = await addTeam();
    const person = await api.addPerson();
    const taken = await invite(owner, person.email);
    expect((await api.call(owner, 'DELETE', `/v1/seller/invites/${taken}`)).statusCode).toBe(204);
    expect(errorOf(await accept(person, taken))).toEqual([404, 'not_found']);
    expect(await auditOf(sellerId)).toEqual([
      { actorId: owner.id, action: 'seller.staff_invited' },
      { actorId: owner.id, action: 'seller.invite_revoked' },
    ]);

    const id = await invite(owner, person.email);
    await api.db
      .update(sellerInvites)
      .set({ expiresAt: new Date(Date.now() - 1_000) })
      .where(eq(sellerInvites.id, id));
    expect(errorOf(await accept(person, id))).toEqual([404, 'not_found']);
    expect((await api.call(owner, 'GET', '/v1/seller/invites')).json()).toEqual({ invites: [] });

    // Inviting again starts the time anew. Only one of several clicks adds them.
    expect(await invite(owner, person.email)).toBe(id);
    const clicks = await Promise.all(Array.from({ length: 4 }, () => accept(person, id)));
    expect(statusesOf(clicks)).toEqual([200, 404, 404, 404]);
    const members = await api.database.query(
      `select 1 from app.seller_members where seller_id = $1 and role = 'staff'`,
      [sellerId],
    );
    expect(members).toHaveLength(1);
  });

  it('lasts as long as the setting says', async () => {
    const { owner } = await addTeam();
    const id = await invite(owner, 'later@example.com');
    const [row] = await api.db.select().from(sellerInvites).where(eq(sellerInvites.id, id));
    const days = ((row?.expiresAt.getTime() ?? 0) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThan(7.01);
  });
});
