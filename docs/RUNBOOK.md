# Runbook

M7 adds deploy, rollback, failed payments and disputes.

## Is it working?

| Check | Meaning |
| --- | --- |
| `GET /health` returns 200 | The API process runs. Restart it when this fails |
| `GET /ready` returns 200 | The API reaches the database. On 503 send traffic elsewhere, but do not restart: a restart does not fix a database |
| `heartbeat` in the worker log, every 5 minutes | The worker takes jobs and schedules fire |

## Find the cause of an error

1. API responses have an `x-request-id` header, and error bodies repeat it as `requestId`, except on `/ready`. Two kinds of reply come from Fastify itself and have no id: to a request it cannot read (400, 408, 431), and a 503 while the API is stopping.
2. Search the logs for that id, or search Sentry for the tag `requestId`. For a job, use `jobId`.
3. Messages show as `[message removed]` outside development, because they can quote user data. Use the type, the code and the stack trace.

## Settings

All settings are environment variables, listed in `packages/config/src/env.ts`. A service with a wrong setting stops at once and names the variable. In staging and production:

- `APP_ENV`, `DATABASE_URL` and `SENTRY_DSN` are required.
- The database connection always uses TLS and checks the certificate. For Supabase, put its certificate in `DATABASE_CA_CERT`.
- Use Supabase's direct connection, or its session pooler on port 5432. Never the transaction pooler on port 6543: it breaks the migration lock and the job queues.

## Change the database

1. Edit `packages/db/src/schema`. Export every table from `index.ts`.
2. Run `npm run db:generate -- --name <what_changes>` and read the SQL. When you rename a column it asks a question, so it needs a person at a terminal.
3. Commit the migration with the schema change. CI fails when one is missing.
4. If another branch added a migration first, merge that branch. Then delete the folder `packages/db/migrations`, run `git checkout <that branch> -- packages/db/migrations`, and generate yours again. Do not edit `meta/_journal.json`. If you had already run your old migration locally, start over locally (below).

Run `npm run db:migrate` before starting the new version. On production a person does this (AGENTS.md section 2).

## Stop

Both services finish their work on SIGTERM and exit within 8 seconds. Give them at least 10 before killing them.

## Start over locally

This deletes your local database:

```bash
docker compose down --volumes
```
