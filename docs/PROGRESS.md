# Progress

| Milestone | State |
| --- | --- |
| M0 Foundation | Passed. Branch `m0-foundation`, [pull request 1](https://github.com/oofski/CardShowRepo/pull/1) |
| M1 Accounts | Passed. Branch `m1-accounts`, [pull request 2](https://github.com/oofski/CardShowRepo/pull/2) |
| M2 Catalog and inventory | Passed, approved by the founder on 2026-12-25. Branch `m2-catalog`, [pull request 3](https://github.com/oofski/CardShowRepo/pull/3) |
| M3 to M9 | Not started |

Each milestone has a branch of its own, on top of the one before. The founder has decided not to merge them for now.

## M0 Foundation (2026-12-25)

**Requirements:** the M0 row of AGENTS.md section 11. It has no PRD requirement of its own. `business.ts` already holds the numbers of DEAL-6, DEAL-7, PAY-2 and the plan table.

**What changed:** `npm run dev` starts everything in a fresh clone. The API has `/health` and `/ready`. The worker runs a heartbeat job. Migrations, settings, logs, error reports and a clean shutdown are in place. CI runs format, lint, types, schema and OpenAPI checks, the tests, and the fresh-clone start.

**Tests added:** 67, on a real Postgres. As a check on the tests, 18 protections were removed one at a time. A check now fails for each of them.

**Review:** four independent reviewers reported 29 problems. All were fixed except one that the second check refuted (`APP_ENV=local` with a remote database is allowed on purpose).

**Not verified:** macOS, Windows, a real Supabase project and a real Sentry project are untested.

**Open questions:** Q3 to Q16 in [DECISIONS.md](DECISIONS.md). None blocks M1.

**Next:** M1.

## M1 Accounts (2026-12-25)

**Requirements:** TRUST-1, TRUST-2, DEAL-10 as changed by the founder (D8), the staff logins of the $100 plan, and the account and admin rows of AGENTS.md section 9.

**What changed:**

- Sign-up and sign-in through Supabase Auth, with a real sign-in server for local development.
- Accounts: `POST`, `GET` and `PATCH /v1/me`. Nobody gets one without confirming that they are 18 or older.
- Verification levels 0 to 3. Level 1 follows from a confirmed email address and phone number. Level 2 follows from payouts, which Stripe turns on in M5. Level 3 is granted by an admin.
- Seller accounts, staff invites and staff removal, under `/v1/seller` and `/v1/invites`.
- Admins look up a user, suspend them, or grant level 3.
- Every change of status, level or role is in `audit_log`.

**Tests added:** the permission table tries each of the 14 routes as 13 kinds of caller and checks that a refused request changes nothing. The rest covers sign-up, forged tokens, invites, simultaneous requests and an outage of Supabase. As a check on the tests, 30 protections were removed one at a time. A test now fails for each of them.

**Not finished on purpose:** onboarding returns a placeholder link until M5, and the API refuses to start in production until then. Plans can only be changed in the database until M5.

**Not verified:** a hosted Supabase project and real text messages.

**Review:** four independent reviewers found 18 problems, and a second agent confirmed each one. 17 are fixed and one became question Q19. The most serious: a removed staff member could rejoin through a second open invite. Two more reviewers checked the fixes and found three minor problems, which are fixed too.

**For M7:** rate limits must also cover requests with a bad token. During an outage of Supabase each one costs a request and an error report.

**Open questions:** Q17 (can staff see cost and profit?), Q18 (second factor for admins) and Q19 (staff after a change of plan) in [DECISIONS.md](DECISIONS.md).

**Next:** M2, catalog and inventory.

## M2 Catalog and inventory (2026-12-25)

**Requirements:** CAT-1 to CAT-5, LIST-1 to LIST-6, SELL-1 (cost and profit only for the owner), the parts of TRUST-2 and TRUST-4 that belong to items, the plan limits, and the server part of the founder's `docs/SLAB_CAPTURE.md`.

**What changed:**

- Catalog: cards and sealed boxes, `GET /v1/cards`, and checklists from CSV by an admin. What a seller types in stays theirs until they publish it (D14).
- Inventory: add, change, delete and publish items, one or many at once. Every new item is private. The plan limit also holds for simultaneous requests (D15).
- Import: an inventory from CSV, all rows or none, with a problem for each wrong cell. It reads the exports of CollX, and those of Card Ladder with a brand column added (D17).
- Scan: the codes of slabs and boxes. A job checks certificates once a grader allows it. None does yet (D16, Q3).
- Photos: uploaded straight to Supabase Storage. A worker checks each one in a process of its own and makes clean pictures (D18).
- Studio pictures: the slab is found, straightened and put on a backdrop, and the number in the photo is compared with the item (D19).

**Tests added:** 100 items import, a free seller cannot publish a 51st, and private items are invisible to others: these are the three conditions of AGENTS.md. The permission table now has every route of M2. `npm run photos:check` goes through the real storage server, also on GitHub. As a check on the tests, 55 protections were removed one at a time. A test now fails for each of them.

**Review:** five independent reviewers reported 60 problems, many of them more than once, and second agents confirmed 58. Those were fixed or became a question. Four more reviewed the fixes and the studio pictures and reported 34 problems. Two more checked those fixes and reported 5, one of them a new fault: two sellers who used the same card at the same moment could block each other. A last check of that commit found 3 small ones. Repeating its collisions showed one more: while the catalog is nearly empty, a large import could become ten times slower. All are fixed. The most serious: one long cell in a spreadsheet stopped the whole API, a seller could find out what others keep private, `$1,234` was imported as `$1`, and one photo of a slab that was cut off broke the list of an inventory.

**Not finished on purpose:** camera screens and corner dragging (M8), public listings and search (M3), selling online (needs the payout check of M5), a grader (Q3), admin pages to correct the catalog (M6).

**Not verified:** real photos of slabs, files from a real Excel, a hosted Supabase project, macOS and Windows. All limits for photos come from generated pictures. Before launch, try about 50 real photos for each grader.

**For M3:** the public card search has no index for its filters yet. Design them together with the real search. **For M7:** rate limits for scans, imports and uploads.

**Open questions:** Q3, Q6 and Q20 to Q26 in [DECISIONS.md](DECISIONS.md).

**Next:** M3, search, listings, shows and booths.
