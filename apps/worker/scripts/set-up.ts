// Gets the database and the photo storage ready for this version, and says what is not set up right at Supabase. For a
// host where a person has a button and no command line (docs/RENDER.md). Safe to repeat.
import { businessConfig, ConfigError, loadConfig } from '@app/config';
import {
  createPool,
  findAddressProblem,
  findDatabaseProblems,
  findOwnerProblem,
  giveAppPassword,
  giveTestShow,
  makeDatabase,
  type Refusal,
  refusalOf,
  runMigrations,
} from '@app/db';
import { createLogger, exitOnFatalError } from '@app/observability';
import {
  createSupabaseAuth,
  createSupabaseStorage,
  makeTestAccounts,
  readTestPhones,
} from '@app/providers';

const LOCKED =
  'Supabase lets nobody in for some minutes, after too many tries with a wrong password. What you have typed can be ' +
  'right. Suspend dealt-cards-api and dealt-cards-worker, wait five minutes, and start this again.';
const OWNER: Record<Refusal, string> = {
  password: 'MIGRATE_DATABASE_URL: the password is not that of the database',
  address:
    'MIGRATE_DATABASE_URL: there is no database at this address. It has to be that of the Session pooler',
  locked: LOCKED,
};

const say = (text: string) => process.stdout.write(`${text}\n`);

/** Whatever goes wrong, this is the last line, so that a person knows what to do. */
function stop(problem: string): never {
  say(`STOPPED. ${problem}`);
  // A person has typed it at one service, and the others have a copy (render.yaml).
  if (/[A-Z]+_[A-Z_]+:/.test(problem)) {
    say(
      'Correct MIGRATE_DATABASE_URL and TEST_ACCOUNTS at dealt-cards-set-up, and everything else at dealt-cards-api. ' +
        'docs/RENDER.md, "When it says STOPPED", goes through it click by click.',
    );
  }
  process.exit(1);
}

/** The names of the settings that are wrong, and never what is in them. */
function readConfig() {
  try {
    return loadConfig(process.env);
  } catch (error) {
    if (error instanceof ConfigError) stop(error.message);
    throw error;
  }
}
const config = readConfig();
const { database, migrateDatabase: owner } = config;
// The message of an error can quote what is in the database.
const logger = createLogger({ service: 'set-up', level: 'info', rawErrorMessages: false });
exitOnFatalError(logger);
/** What a person has to change at Supabase. */
const problems: string[] = [];

async function part(
  title: string,
  work: () => Promise<void>,
  problem = 'Something else is wrong. Send the lines above to the builder.',
): Promise<void> {
  say(title);
  try {
    await work();
  } catch (error) {
    logger.error({ err: error }, 'failed');
    stop(refusalOf(error) === 'locked' ? LOCKED : problem);
  }
}

/** Phone numbers with a fixed code at Supabase. Whoever has one gets an account that can do everything. */
const testPhones = readTestPhones(process.env['TEST_ACCOUNTS'] ?? '');
if (testPhones === undefined) {
  stop('TEST_ACCOUNTS: numbers of 11 digits that begin with 1, with commas between them');
}
if (testPhones.length > 0 && config.appEnv === 'production') {
  stop('TEST_ACCOUNTS: remove it. Real people use this version');
}
if (owner === undefined) stop('MIGRATE_DATABASE_URL: required, with the owner of the tables');
const problem = findAddressProblem(owner.url, database.url);
if (problem !== undefined) stop(problem);

// Supabase needs up to two minutes to open again, and often some seconds for a new password.
const patience = {
  forMs: 180_000,
  everyMs: 10_000,
  onWait: () => say('Supabase lets nobody in yet. This tries again, for up to three minutes.'),
};
await part('1 of 5: the tables', async () => {
  const refusal = await findOwnerProblem(owner, patience);
  if (refusal !== undefined) stop(OWNER[refusal]);
  await runMigrations(owner);
});
await part('2 of 5: the password of the app', async () => {
  const answer = await giveAppPassword(owner, database, patience);
  if (answer !== 'given' && answer !== 'kept') stop(LOCKED);
  say(answer === 'given' ? 'It has a new one.' : 'It has it.');
  const pool = createPool(database, { applicationName: 'set-up', onConnectionError: () => {} });
  problems.push(...(await findDatabaseProblems(pool)).map((one) => `Database: ${one}`));
  await pool.end();
});
// The test world of the team (D73). Without it nobody can test, and everything else works, so nothing stops here.
const testWorld = config.testWorld?.migrateDatabase;
if (testWorld?.mustBe !== undefined) {
  try {
    await makeDatabase(owner, testWorld.mustBe);
    await runMigrations(testWorld);
    say('The test world is there.');
  } catch (error) {
    logger.error({ err: error }, 'no test world');
    say('The test world is NOT there, so nobody can use testing mode. Everything else goes on.');
  }
}
await part(
  '3 of 5: the place for the photos',
  async () => {
    const storage = createSupabaseStorage({
      ...config.storage,
      maxBytes: businessConfig.photos.uploadBytes,
    });
    await storage.prepare();
    problems.push(...(await storage.findProblems()).map((one) => `Photos: ${one}`));
  },
  'STORAGE_URL or SUPABASE_SECRET_KEY: the photo storage of Supabase does not take them',
);
await part(
  '4 of 5: the settings of the sign-in',
  async () => {
    const found = await createSupabaseAuth(config.auth).findProblems();
    problems.push(...found.map((one) => `Sign-in: ${one}`));
  },
  'AUTH_URL or AUTH_PUBLISHABLE_KEY: the sign-in of Supabase does not take them',
);
if (problems.length > 0) stop(`Please correct this at Supabase:\n- ${problems.join('\n- ')}`);
if (testPhones.length > 0) {
  await part('5 of 5: the test accounts and a show', async () => {
    const { made, repaired } = await makeTestAccounts(testPhones, {
      authUrl: config.auth.url,
      secretKey: config.storage.secretKey,
    });
    say(`There are ${testPhones.length}, and ${made} of them are new. Repaired: ${repaired}.`);
    const pool = createPool(database, { applicationName: 'set-up', onConnectionError: () => {} });
    const show = await giveTestShow(pool);
    await pool.end();
    say(show === 'given' ? 'There is a new test show, open now.' : 'The test show is there.');
  });
}
say('READY. Now start the API, the worker and the website.');
