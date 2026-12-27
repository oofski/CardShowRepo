import { businessConfig } from '@app/config';
import { type Transaction, withTransaction } from '@app/db';
import { SPORTS } from '@app/domain';
import type { PaymentProvider } from '@app/providers';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf, callerOf, membershipOf } from '../access.ts';
import { errorBodySchema } from '../errors.ts';
import { idSchema, lineSchema } from '../fields.ts';
import { COLUMNS, WARNINGS } from '../import-rows.ts';
import { importCards, importItems } from '../imports.ts';
import type { Gate } from '../limits.ts';
import { LINES_PER_ROW } from '../spreadsheet.ts';

const file = z
  .instanceof(Buffer)
  // zod cannot describe a Buffer in OpenAPI by itself.
  .meta({ type: 'string', format: 'binary', description: 'The file as it is' });
const sport = z.enum(SPORTS).optional().describe('For a list without a column for the sport');
const dryRun = z.stringbool().default(false).describe('Only check the file, and import nothing');
const about = {
  encoding: z.string().describe('With windows-1252, look whether names with accents are right'),
  ignoredColumns: z.array(z.string()),
  skippedRows: z.int().describe('Rows above the header'),
  warnings: z.array(
    z.object({
      row: z.int(),
      column: z.string(),
      issue: z.enum(WARNINGS),
      known: z.string().optional().describe('What the row becomes, where that is not what it says'),
    }),
  ),
};
const columnList = Object.values(COLUMNS)
  .map(([name]) => name)
  .join(', ');

const { importRows, importColumns } = businessConfig.inventory;
const FILE_REFUSALS =
  '400 invalid_file: we cannot read it, and details say why (excel_file: ask for a CSV file. too_many_rows, ' +
  `more than ${importRows}, or more than ${LINES_PER_ROW * importRows} lines with the empty ones: delete the ` +
  `empty lines, or import it in parts. too_many_columns, more than ${importColumns}: delete the columns without a ` +
  'name). 400 invalid_rows: ' +
  'nothing was imported. Show details, where the path has the row and the column and known has what we have ' +
  'instead, and let the person correct the file.';

/** Takes CSV and nothing else, and no other route takes it. */
export const importRoutes: FastifyPluginAsyncZod<{
  pool: Pool;
  payments: Pick<PaymentProvider, 'isOn'>;
  imports: Gate;
}> = async (app, { pool, payments, imports }) => {
  app.removeAllContentTypeParsers();
  app.addContentTypeParser(
    // The last one is what Windows calls a .csv file when Excel is installed.
    ['text/csv', 'text/tab-separated-values', 'application/vnd.ms-excel'],
    { parseAs: 'buffer', bodyLimit: businessConfig.inventory.importBytes },
    (_req, body, done) => done(null, body),
  );

  app.post(
    '/items/import',
    {
      config: { access: { who: 'seller_member', minLevel: 1 }, limit: 'imports' },
      schema: {
        summary: 'Add items from a spreadsheet',
        description:
          'Send a CSV file, or cells that were copied from a spreadsheet. The header names the ' +
          `columns, in any order: ${columnList}. Names that other programs use work too. All rows are ` +
          'imported or none. Everything is private at first, and ships when the row does not say. While payments ' +
          'are off (onlinePayments is false in GET /settings) such a row does not ship, and one whose column Ships ' +
          'says yes cannot get the visibility live: POST /items/bulk refuses that with payments_off, but not teaser ' +
          'and next_show. So let the person write no into that column before, or change each of these items with ' +
          'ships=false in PATCH /items/{itemId}. ' +
          `${FILE_REFUSALS} 403 owner_only: the list says what the items have cost, and only the owner can do ` +
          'that. Leave out the column cost. 409 already_imported: ask whether they want all of it twice, and ' +
          'then send it again with repeat=true.',
        tags: ['Inventory'],
        consumes: ['text/csv'],
        querystring: z.strictObject({
          sellerId: idSchema.optional(),
          sport,
          dryRun,
          repeat: z.stringbool().default(false).describe('Import a file that was imported before'),
        }),
        body: file,
        response: {
          200: z.object({ imported: z.int(), ...about }),
          404: errorBodySchema,
          409: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { sellerId, role } = membershipOf(req, req.query.sellerId);
      const author = { sellerId, userId: accountOf(req).id };
      const { repeat, sport: defaultSport } = req.query;
      const options = {
        file: req.body,
        sport: defaultSport,
        ships: payments.isOn,
        repeat,
        isOwner: role === 'owner',
      };
      return imports(callerOf(req), () =>
        runOrTry(pool, req.query.dryRun, (tx) => importItems(tx, author, options)),
      );
    },
  );

  app.post(
    '/admin/cards/import',
    {
      config: { access: { who: 'admin' }, limit: 'imports' },
      schema: {
        summary: 'Add a checklist to the catalog',
        description:
          'Only a list that we have the right to use. The columns are those of an item. ' +
          FILE_REFUSALS,
        tags: ['Admin'],
        consumes: ['text/csv'],
        querystring: z.strictObject({
          source: lineSchema(80)
            .refine((name) => name.toLowerCase() !== 'seller', 'This name has a meaning of its own')
            .describe('Where the list comes from'),
          sport,
          dryRun,
        }),
        body: file,
        response: {
          200: z.object({
            added: z.int(),
            confirmed: z.int().describe('Cards that a seller had typed in'),
            updated: z
              .int()
              .describe(
                'Cards that came from a list before, with a new value for autograph or rookie',
              ),
            conflicts: z
              .array(z.object({ row: z.int(), cardId: idSchema }))
              .describe(
                'Cards that the catalog had with another player. They stay next to those of the list',
              ),
            joined: z
              .array(z.object({ row: z.int(), withRow: z.int() }))
              .describe(
                'Rows that became one card with several players. Look whether that is right',
              ),
            ...about,
          }),
        },
      },
    },
    async (req) => {
      const { source, sport: defaultSport } = req.query;
      const options = { file: req.body, sport: defaultSport, source, userId: accountOf(req).id };
      return imports(callerOf(req), () =>
        runOrTry(pool, req.query.dryRun, (tx) => importCards(tx, options)),
      );
    },
  );
};

class TriedOut<T> extends Error {
  readonly result: T;
  constructor(result: T) {
    super('tried out');
    this.result = result;
  }
}

/** A dry run does everything and takes it back, so it finds exactly what the real one would. */
async function runOrTry<T>(
  pool: Pool,
  isTry: boolean,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  try {
    return await withTransaction(pool, async (tx) => {
      const result = await work(tx);
      if (isTry) throw new TriedOut(result);
      return result;
    });
  } catch (error) {
    if (error instanceof TriedOut) return error.result as T;
    throw error;
  }
}
