import { certLookups, createDatabase, items } from '@app/db';
import { certPage, cleanUpc, GRADERS, readSlabCode } from '@app/domain';
import { and, asc, eq, ne } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { membershipOf } from '../access.ts';
import { findBoxByUpc } from '../catalog.ts';
import { errorBodySchema, HttpError } from '../errors.ts';
import { idSchema, sealedProductSchema } from '../fields.ts';
import { certCheckSchema } from './items.ts';

const tags = ['Scan'];
const member = { access: { who: 'seller_member', minLevel: 1 } } as const;
const sellerId = idSchema
  .optional()
  .describe('Required for someone who belongs to several sellers');
const code = z.string().trim().min(1).max(300);

const PROBLEMS = {
  grader_required: 'Several graders use such numbers. Say which one it is',
  grader_differs: 'This code belongs to another grader',
  not_a_cert: 'This is not the certificate number of a slab',
};

const recordSchema = z
  .object({
    year: z.string().nullable(),
    brand: z.string().nullable(),
    cardNumber: z.string().nullable(),
    player: z.string().nullable(),
    variety: z.string().nullable(),
    grade: z.string().nullable(),
  })
  .describe('What the grader says is on the label. A proposal: the seller has to confirm it');

/** What a camera has read. Nothing is saved here: the seller confirms first, and then adds the item. */
export const scanRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async (app, { pool }) => {
  const db = createDatabase(pool);

  app.post(
    '/scan/cert',
    {
      config: { ...member, limit: 'scans' },
      schema: {
        summary: 'Read the code of a slab',
        description:
          'Send the text of the QR code or barcode as it is, or a typed number. A link names its ' +
          'grader. For a bare number, send the grader too. A 400 is grader_required (ask which one it is), ' +
          'grader_differs (the code belongs to another grader than the one that you sent: send it without) or ' +
          'not_a_cert (let the person scan it again, or type the number).',
        tags,
        body: z.strictObject({ sellerId, code, grader: z.enum(GRADERS).optional() }),
        response: {
          200: z.object({
            grader: z.enum(GRADERS),
            certNumber: z.string(),
            check: certCheckSchema,
            record: recordSchema.nullable(),
            page: z.url().describe('Where a person can look it up at the grader'),
            itemIds: z.array(idSchema).describe('Items of this seller that have it already'),
          }),
          404: errorBodySchema,
        },
      },
    },
    async (req) => {
      const membership = membershipOf(req, req.body.sellerId);
      const slab = readSlabCode(req.body.code, req.body.grader);
      if ('problem' in slab) {
        const { problem } = slab;
        throw new HttpError(400, problem, PROBLEMS[problem], [{ path: '/code', issue: problem }]);
      }
      const { grader, certNumber } = slab;
      const [lookup] = await db
        .select()
        .from(certLookups)
        .where(and(eq(certLookups.grader, grader), eq(certLookups.certNumber, certNumber)));
      const existing = await db
        .select({ id: items.id })
        .from(items)
        .where(
          and(
            eq(items.sellerId, membership.sellerId),
            eq(items.grader, grader),
            eq(items.certNumber, certNumber),
          ),
        )
        .orderBy(asc(items.createdAt))
        .limit(20);
      // We only ask graders about slabs in an inventory. So an answer for a stranger's private slab would
      // tell that someone has it.
      const published = and(
        eq(items.grader, grader),
        eq(items.certNumber, certNumber),
        ne(items.visibility, 'private'),
      );
      const mayKnow = existing.length > 0 || (await db.$count(items, published)) > 0;
      const answer = mayKnow ? lookup : undefined;
      return {
        ...slab,
        check: answer?.status ?? ('not_checked' as const),
        record: answer?.record ? recordSchema.parse(answer.record) : null,
        page: certPage(grader, certNumber),
        itemIds: existing.map((item) => item.id),
      };
    },
  );

  app.post(
    '/scan/upc',
    {
      config: { ...member, limit: 'scans' },
      schema: {
        summary: 'Read the barcode of a sealed box',
        description:
          'Send the digits as the scanner gives them. product is null for a new one. A 400 is not_a_upc: let ' +
          'the person scan it again, or type the digits.',
        tags,
        body: z.strictObject({
          sellerId,
          code,
          format: z
            .string()
            .max(20)
            .optional()
            .describe('As the scanner names it: upc_a, ean_13, upc_e, ean_8, itf'),
        }),
        response: {
          200: z.object({
            upc: z.string().describe('14 digits'),
            product: sealedProductSchema.nullable(),
          }),
          404: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { sellerId: id } = membershipOf(req, req.body.sellerId);
      const upc = cleanUpc(req.body.code, req.body.format === 'upc_e');
      if (upc === undefined) {
        throw new HttpError(400, 'not_a_upc', 'This is not the barcode of a product', [
          { path: '/code', issue: 'not_a_upc' },
        ]);
      }
      return { upc, product: (await findBoxByUpc(db, id, upc)) ?? null };
    },
  );
};
