import { createDatabase, users } from '@app/db';
import type { AuthProvider } from '@app/providers';
import { eq } from 'drizzle-orm';
import type { Pool } from 'pg';

import { testingOver } from '../errors.ts';

/**
 * Signs in the people of the test world (D73). They have no sign-in of their own: what this gets as a token is the id of
 * somebody whom the door has let through. So it never asks Supabase, and it cannot touch the sign-in of the admin, which
 * is a real one.
 */
export function createTestAuth(pool: Pool): AuthProvider {
  const db = createDatabase(pool);
  async function find(id: string): Promise<typeof users.$inferSelect> {
    const [user] = await db.select().from(users).where(eq(users.id, id));
    if (user?.status !== 'active') throw testingOver();
    return user;
  }
  const fine = () => Promise.resolve();

  return {
    async verifyToken(id) {
      const { email, phone } = await find(id);
      // Always from now, so that "Sign out on all phones" leaves a tester where they are.
      const now = new Date();
      const isPlain = { hasSecondFactor: false, cameWithMicrosoft: false };
      return { userId: id, email, phone, ...isPlain, signedInAt: now, issuedAt: now };
    },
    checkSession: fine,
    endSessions: fine,
    endOtherSessions: fine,
    async fetchConfirmedContacts(id) {
      const { email, emailConfirmedAt, phone, phoneConfirmedAt } = await find(id);
      return { email, emailConfirmedAt, phone, phoneConfirmedAt };
    },
    fetchMicrosoftContacts: () => Promise.resolve(undefined),
    findProblems: () => Promise.resolve([]),
  };
}
