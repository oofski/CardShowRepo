# Progress

| Milestone | State |
| --- | --- |
| M0 Foundation | Built and reviewed. CI has not run on GitHub yet, so not passed |
| M1 Accounts | In progress |
| M2 to M9 | Not started |

## M0 Foundation (2026-12-25)

**Requirements:** the M0 row of AGENTS.md section 11. It has no PRD requirement of its own. `business.ts` already holds the numbers of DEAL-6, DEAL-7, PAY-2 and the plan table.

**What changed:** `npm run dev` starts everything in a fresh clone. The API has `/health` and `/ready`. The worker runs a heartbeat job. Migrations, settings, logs, error reports and a clean shutdown are in place. CI runs format, lint, types, schema and OpenAPI checks, the tests, and the fresh-clone start.

**Tests added:** 67, on a real Postgres. As a check on the tests, 18 protections were removed one at a time. A check now fails for each of them.

**Review:** four independent reviewers reported 29 problems. All were fixed except one that the second check refuted (`APP_ENV=local` with a remote database is allowed on purpose).

**Not verified:** the workflow has never run on GitHub, because the repository does not exist yet. macOS, Windows, a real Supabase project and a real Sentry project are untested.

**Open questions:** Q3 to Q16 in [DECISIONS.md](DECISIONS.md). None blocks M1.

**Next:** M1.
