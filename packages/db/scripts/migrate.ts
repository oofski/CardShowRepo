import { loadConfig } from '@app/config';

import { runMigrations } from '../src/index.ts';

await runMigrations(loadConfig(process.env).database);
