# Card Show Marketplace

A marketplace for sports card singles and sealed wax, at card shows and online. The product name is still open.

- What we build: [docs/PRD.md](docs/PRD.md)
- How we build it, for people and AI agents: [AGENTS.md](AGENTS.md)
- Where we are: [docs/PROGRESS.md](docs/PROGRESS.md)
- Decisions and open questions: [docs/DECISIONS.md](docs/DECISIONS.md)
- Running it: [docs/RUNBOOK.md](docs/RUNBOOK.md)
- The API that apps can rely on: [apps/api/contract.json](apps/api/contract.json), and every route with its description on the documentation page of a running API (see below)

## Start

You need [Node 26](https://nodejs.org) and [Docker](https://docs.docker.com/get-started/get-docker/), running. Then:

```bash
npm run dev
```

This installs the packages, starts Postgres and Supabase's servers for sign-in and photos, migrates the database, and runs the API and the worker. Both restart when you save a file. The API documentation is at <http://127.0.0.1:3000/documentation>. Mail that the sign-in server sends is caught at <http://127.0.0.1:54331>. Ctrl-C stops the services; the containers keep running so the next start is quick.

It has been run on Linux only. macOS and Windows are untested.

## Everyday commands

| Command | What it does |
| --- | --- |
| `npm run check` | What the job "checks" does in CI, except that it does not compare `contract.json` with the one on `main`. Needs Postgres running, and Docker. The jobs for the image, the restore, the load and the fresh clone have commands of their own below. Packages and secrets are only checked in CI |
| `npm test` | Tests only. Two files start services and databases of their own, so it needs Docker |
| `npm run auth:check` | Signs up on the real local sign-in server, and tries 40 wrong passwords. Run it after a change to sign-in. Needs the containers of `npm run dev` |
| `npm run format` | Formats the code |
| `npm run db:generate -- --name <name>` | Writes a migration after a change in `packages/db/src/schema` |
| `npm run photos:check` | Uploads photos to the real local storage server. Run it after a change to photos. Needs the same containers |
| `npm run image:check` | Runs the API and the worker from their image, with the settings of production. Needs `docker build -t card-show .` first |
| `npm run restore:check` | Makes a backup, brings it back into an empty project and signs in there. Needs `docker build -t card-show-backup backup` too |
| `npm run load` | Many people at once on real processes, for 4 minutes, with the times. Needs Docker and a computer that does nothing else, see [the RUNBOOK](docs/RUNBOOK.md#load) |
| `npm run load:quick` | The same in 40 seconds, without the times. CI runs it |
| `npm run supabase:diff` | Compares the settings of a Supabase project with `supabase/config.toml`, see [the RUNBOOK](docs/RUNBOOK.md#set-up-the-supabase-project) |
| `npm run supabase:push` | Sends them there. A person does it |
| `npm run stripe:prepare` | Sets up prices and pages in a Stripe sandbox. Needs a test key, see [the RUNBOOK](docs/RUNBOOK.md#stripe) |
| `npm run stripe:check` | Pays and refunds with test cards on Stripe itself. The same |
| `npm run db:seed` | Fills an empty local database with made-up sellers, listings and shows |
| `npm run openapi` | Updates `apps/api/openapi.json` after a change to a route |
| `npm run openapi:freeze` | Freezes a new version of the API, see [the RUNBOOK](docs/RUNBOOK.md#change-the-api) |

## Layout

| Folder | Contents |
| --- | --- |
| `apps/api` | HTTP routes |
| `apps/worker` | Background jobs |
| `packages/domain` | Pure business rules: who may do what, what makes two cards the same, what an item needs to be published, fees, and which step a sale can take |
| `packages/payments` | What moves money, for the API and the worker: charge, refund, payout, bank cases, plans |
| `packages/db` | Schema, migrations, connection pool, job queues |
| `packages/providers` | Interfaces and adapters for outside services: sign-in, photo storage, payments (Stripe), graders, links to past sales elsewhere, messages to phones (none yet) |
| `packages/config` | `env.ts`: settings per environment. `business.ts`: fees, limits, expiry windows, plan prices |
| `packages/observability` | Logs, error reports, clean exit |

Node runs the TypeScript files directly, so there is no build step. Import with the real extension: `./file.ts`.
