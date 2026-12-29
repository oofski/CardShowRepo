// Gets the database and the photo storage ready for this version, and says what is not set up right at Supabase. For a
// host where a person has a button and no command line (docs/RENDER.md). Safe to repeat.
import { businessConfig, loadConfig } from '@app/config';
import {
  createPool,
  findAddressProblem,
  findDatabaseProblems,
  findOwnerProblem,
  giveAppPassword,
  runMigrations,
} from '@app/db';
import { createLogger, exitOnFatalError } from '@app/observability';
import {
  createSupabaseAuth,
  createSupabaseStorage,
  makeTestAccounts,
  readTestPhones,
} from '@app/providers';

const config = loadConfig(process.env);
const { database, migrateDatabase: owner } = config;
const say = (text: string) => process.stdout.write(`${text}\n`);

function stop(problem: string): never {
  say(`STOPPED. ${problem}`);
  process.exit(1);
}
/** Phone numbers with a fixed code at Supabase. Whoever has one gets an account that can do everything. */
const testPhones = readTestPhones(process.env['TEST_ACCOUNTS'] ?? '');
if (testPhones === undefined) {
  stop('TEST_ACCOUNTS: phone numbers such as 12025550101, with commas between them');
}
if (testPhones.length > 0 && config.appEnv === 'production') {
  stop('TEST_ACCOUNTS: remove it. Real people use this version');
}
if (owner === undefined) stop('MIGRATE_DATABASE_URL: required, with the owner of the tables');
const problem = findAddressProblem(owner.url, database.url);
if (problem !== undefined) stop(problem);
// From here on a message can quote what is in the database.
exitOnFatalError(createLogger({ service: 'set-up', level: 'info', rawErrorMessages: false }));
const ownerProblem = await findOwnerProblem(owner);
if (ownerProblem !== undefined) stop(ownerProblem);

say('1 of 4: the tables');
await runMigrations(owner);
say('2 of 4: the password of the app');
say((await giveAppPassword(owner, database)) === 'given' ? 'It has a new one.' : 'It has it.');
say('3 of 4: the place for the photos');
const storage = createSupabaseStorage({
  ...config.storage,
  maxBytes: businessConfig.photos.uploadBytes,
});
await storage.prepare();

say('4 of 4: a look at the settings of Supabase');
const pool = createPool(database, { applicationName: 'set-up', onConnectionError: () => {} });
const problems = [
  ...(await createSupabaseAuth(config.auth).findProblems()).map((one) => `Sign-in: ${one}`),
  ...(await storage.findProblems()).map((one) => `Photos: ${one}`),
  ...(await findDatabaseProblems(pool)).map((one) => `Database: ${one}`),
];
await pool.end();
if (problems.length > 0) stop(`Please correct this at Supabase:\n- ${problems.join('\n- ')}`);
if (testPhones.length > 0) {
  const { made, repaired } = await makeTestAccounts(testPhones, {
    authUrl: config.auth.url,
    secretKey: config.storage.secretKey,
  });
  say(`Test accounts: ${testPhones.length}, and ${made} of them are new. Repaired: ${repaired}.`);
}
say('READY. Now start the API, the worker and the website.');
