# Progress

| Milestone | State |
| --- | --- |
| M0 Foundation | Passed. Branch `m0-foundation`, [pull request 1](https://github.com/oofski/CardShowRepo/pull/1) |
| M1 Accounts | Passed. Branch `m1-accounts`, [pull request 2](https://github.com/oofski/CardShowRepo/pull/2) |
| M2 Catalog and inventory | Passed, approved by the founder on 2026-12-25. Branch `m2-catalog`, [pull request 3](https://github.com/oofski/CardShowRepo/pull/3) |
| M3 Search, listings, shows and booths | Passed. Branch `m3-browse`, [pull request 4](https://github.com/oofski/CardShowRepo/pull/4) |
| M4 Offers, booth sales, messages, profit and loss | Passed. Branch `m4-deals`, [pull request 5](https://github.com/oofski/CardShowRepo/pull/5) |
| M5 Payments, shipping, disputes, ratings, plans | Built and reviewed. The run on Stripe itself is still missing, and M5 does not count as passed before that. The founder wants payments to be one of the last things. Branch `m5-payments`, [pull request 6](https://github.com/oofski/CardShowRepo/pull/6) |
| M6 Bids, market page, news, admin tools | Passed. Branch `m6-market`, [pull request 7](https://github.com/oofski/CardShowRepo/pull/7) |
| M7 Harden | Passed, signed off by the founder on 2026-12-28. What needs a real server is still to do before the first show ([list](SIGN_OFF.md)). Branch `m7-harden`, [pull request 8](https://github.com/oofski/CardShowRepo/pull/8) |
| M8 The app | Passed on 2026-12-28. Payments in the app only ran against our stand-in for Stripe, and nobody has tried it on a real phone yet. Branch `m8-app`, [pull request 9](https://github.com/oofski/CardShowRepo/pull/9) |
| M9 Website | Passed on 2026-12-29. What only a person can try, and what a lawyer has to read, is in [FOUNDER.md](FOUNDER.md). Branch `m9-website`, [pull request 10](https://github.com/oofski/CardShowRepo/pull/10) |

Each milestone has a branch of its own, on top of the one before. The founder has decided not to merge them for now. What only the founder can do is in [FOUNDER.md](FOUNDER.md).

The founder's order of 2026-12-26: build M6 to M9 one after the other. A project manager agent, which has built nothing, checks each milestone before the next one starts. Where a decision is missing, a careful default is built and the question written down.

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

## M3 Search, listings, shows and booths (2026-12-25)

**Requirements:** the All cards, Booths and Card screens of PRD section 4 as far as they show items, "search results in under one second" and "cost and profit data never reach other users" (section 7), LIST-2, LIST-3 and LIST-6 for buyers, and what an organizer needs to set up a show (section 3).

**What changed:**

- `GET /v1/listings`: search, filters, four orders, pages and a count. `GET /v1/listings/{id}`: one item with all its photos (D20, D21).
- Search words: "psa10 wemby", "#US-175" and "acuna" find what a collector means. A typing mistake is corrected when nothing was found.
- Shows and booths: an admin adds a show, an organizer runs it, sellers say where they are, and everyone sees the booths with the number of items (D22, Q27).
- Items for "the next show" appear at the right booth without a job that changes them.
- Cards can say that they are an autograph or a rookie card, in forms and in spreadsheets.
- `GET /v1/cards?q=`: the search box for a seller who holds a card.
- `npm run db:seed`: made-up data for the local database.

**How it was built:** by agents at the same time, each in its own copy of the code. Another agent reviewed each part, and the mistakes were corrected before the parts were joined: 33 problems. Then three more reviewed the whole, and second agents checked what they found. They reported 14 problems. One is left for M7, and the others are fixed. A check of these corrections found 3 small mistakes in them, which are fixed too. The most serious: a seller could be announced for days of a show that they never saw, and a database from before M3 kept cards that no search found.

**Tests added:** with 100,000 listings every search has to answer in under a second. The slowest took about 0.1 seconds. Searches in 150 random combinations have to find the same as a plain query over the real tables. All public answers are searched for private values, and a new column fails a test until it is marked as public or hidden. Changes at the same moment, thousands of them, must not leave one listing wrong.

**Not finished on purpose:** bids, watching, comps and following (M6), offers (M4), the count of bids in the order (M6), screens (M8).

**Not verified:** a hosted Supabase project, and how good the results are with real cards. The names in the test data are made up.

**For M6:** a page where admins correct a card must not change the words of one card twice in a transaction (see the migration). **For M7:** rate limits for searches. `/v1/cards` takes more than a second when 20 people at once look for something as wide as "psa 10". Working out which cards are public has to become cheaper.

**Open questions:** Q27 to Q34 in [DECISIONS.md](DECISIONS.md).

**Next:** M4, offers, reservations, booth sales and messages.

## M4 Offers, booth sales, messages, profit and loss (2026-12-26)

**Requirements:** DEAL-1, DEAL-4, DEAL-6, DEAL-7, DEAL-8 and DEAL-10, PAY-1, SELL-1, SELL-3, and the Offers, Sales, Trust and Messages rows of AGENTS.md section 9 as far as they need no payment.

**What changed:**

- Offers and counteroffers, in person (30 minutes, then held for 30 minutes) and online (48 hours). One accept holds the item and closes all other offers. `GET /v1/deals` shows what is open and whose turn it is.
- The clock ends offers and holds. A job each minute writes it down, and nothing depends on it.
- An offer closes when its item is taken down, becomes another card, stops shipping or gets cheaper than the offer.
- Booth sales with the price that was paid, also hours later from a phone that was offline. **A booth sale is final** (decided by the founder, Q35).
- Sales and purchases, profit and loss in all, for each show and for each item, and expenses. Only the owner sees them. An unknown cost is never counted as 0.
- One conversation for each buyer and item. Blocks work in both directions and close the open offers between the two. Reports are read in the database until M6, see the [RUNBOOK](RUNBOOK.md#reports).
- The seller sees who of the staff answered an offer or sold an item. The buyer never does.

**Passes when 50 simultaneous accepts on one item give exactly one reservation:** they do, over real HTTP and in every round. Tried with 50 offers accepted at once, one offer accepted 50 times, and a mix of the seller and buyers.

**Tests added:** about 780, now 3,031 in all. The permission table tries 24 more routes as 18 kinds of caller. One test does everything of a busy day at once and then checks eight rules in the tables. As a check on the tests, 60 rules were removed one at a time, and a test fails for each of them, except one that only matters when two transactions begin in the same microsecond.

**Review:** three reviewers checked the parts and found 10 problems, four more checked the whole and found 17. One was refuted, two went away with the decision that a sale is final, and all others are fixed. An eighth reviewer checked the corrections and approved the milestone. The most serious: correcting a card that the seller has several copies of left the offers for the other copies open, so a buyer could have got another card.

**A test of M3 was wrong:** it changed items that it had not locked, which the API never does, and ended in a deadlock about once in 18 runs.

**Not finished on purpose:** nobody can sell online before M5. Accepting an online offer holds the item and charges nothing.

**Not verified:** a real show with bad reception, and phones. No app exists yet.

**For M7:** rate limits also for reports and new conversations. One person can open one for every public item. The list of pending offers takes about 20 ms for a seller with 1,700 open offers.

**For M8:** the app has to ask before it marks an item as sold.

**Open questions:** Q36 to Q47 in [DECISIONS.md](DECISIONS.md). The most important is Q41: nothing tells a seller about an offer while the app is closed.

**Next:** M5.

## M5 Payments, shipping, disputes, ratings, plans (2026-12-26)

**Requirements:** DEAL-4, DEAL-7, PAY-1 to PAY-3, TRUST-1 to TRUST-3, the ratings of TRUST-5, the plan table of PRD section 6, sections 6 to 8 of AGENTS.md, and the Account, Offers, Sales, Trust and Billing rows of its section 9.

**What changed:**

- A buyer saves a card and an address, and makes an online offer. When it is accepted the card is charged. We hold the money until 48 hours after delivery, and then pay the seller their share.
- A payment that fails can be fixed for 24 hours. A sale that is cancelled, or not sent in 5 days, gives all the money back.
- Sellers ship with a tracking number. Buyers report a damaged, fake or wrong card with photos, or a parcel that never came. The two settle it, or an admin decides.
- Both sides rate each other, and see it when both have done so, or after 14 days.
- Sellers pass the check for payouts and buy the $30 or $100 plan on pages of Stripe. Without a plan the profit reports are closed (Q39).
- Webhooks only make the app look again. What none has told us is found by jobs. What only a person can settle raises an alarm, see the [RUNBOOK](RUNBOOK.md#failed-payments-and-alarms-about-money).
- Only test keys are accepted, and production does not start.

**Passes when a full test purchase, refund and dispute pass and repeated webhooks change nothing:** `test/milestone-5.test.ts` does it with the real API and the real worker, through the routes only. It also has a case at the bank and a plan. Then every event comes again, in reverse and twice at once, and no table has changed. **Stripe itself is a stand-in there.** The run on Stripe needs the founder's test account, and M5 does not count as passed before that.

**Tests added:** about 1,200, now about 4,280 in all. The permission table tries 28 more routes. A simulation makes 300 sales with lost answers and with events that come late, twice or never, and compares each with the money at the provider in the end. As a check on the tests, more than 100 rules were removed one at a time, and tests were added for those that nothing noticed.

**Review:** three reviewers checked the parts and found 20 problems, four more checked the whole and found 16 different ones. Two were refuted, and all others are fixed. The most serious: a buyer who had sent a card back could lose the card and the money, a refund by hand that failed later left the buyer with nothing, and after a refund of a part the seller was never paid. The last review also showed that the test of this milestone had failed since the last join, because nobody had run it again.

**Gate:** the project manager agent said no at first. The random simulation of 300 sales failed on GitHub now and then, because it stopped one look too early. The worker would have started in production, although this file and the RUNBOOK said that it does not. And the RUNBOOK could have led someone to pay a seller twice after a refund of a part. All three are corrected. The second check, with all 4,278 tests green on GitHub, said that M6 may start (2026-12-26).

**Not finished on purpose:** no refund of a part, no tracking from the carriers, nothing that tells people about a payment or a dispute while the app is closed (Q41), and TRUST-5 has only its ratings (Q59).

**Not verified:** Stripe itself. Above all: whether another card can finish a payment that was declined, and the steps in the RUNBOOK. Also look at what the script of Stripe reports: once a form for a payment card was open, it stays on the page until the app is loaded again, and might tell Stripe the addresses of later pages, with the words of a search.

**For M7:** rate limits also for the routes that ask Stripe: `/seller/refresh`, `/seller/onboarding`, `/subscriptions`, `/me/payment-methods` and `/sales/{id}/pay`. Fifteen refreshes of one seller at the same moment already bring errors 500.

**For M8:** show prices and limits of the plans from the settings, and `GET /sales?open=true` as the list of what is to do.

**Open questions:** Q8 to Q12, Q19 and Q47 to Q59 in [DECISIONS.md](DECISIONS.md). Q47 to Q51 need an answer before this is merged.

**Next:** M6.

## M6 Bids, market page, news, admin tools (2026-12-26)

**Requirements:** DEAL-2, DEAL-3, DEAL-5, DEAL-7 and DEAL-9 for bids, COMP-1 and COMP-2, SELL-2, the market view of the PRD, TRUST-4 and the Admin part, and the Bids, Sales, Trust, Reports and Admin rows of AGENTS.md section 9.

**What changed:**

- People bid on a card in one exact grade, or on a sealed box, with their name or without. Everyone sees bids as they were at the last full hour. A seller who has the card accepts, and then it is a sale like any other in M5.
- The page of a card shows what it costs now, what people bid, and what it was sold for online. The feed shows the last sales. The buyer decides whether their name is there.
- One list of news in the app for offers, bids, sales, messages, tables, shows and want lists. Nothing leaves the app yet (Q41).
- Want lists with a highest price, also for cards that nobody has listed. People follow sellers, items and shows.
- Admins sign in with a second factor. They decide about reports, take items and ratings down, warn and suspend, correct and join cards. Everyone can answer once. Nobody decides about their own case.
- Our own check finds the same certificate at two sellers, and photos of someone else's slab.

**Passes when the anonymous identity never appears in public responses:** `test/milestone-6.test.ts` was written by an agent that had built none of it. It takes the list of public routes from the app, so a new one is noticed. It fills a market through the routes, reads every public page, puts other people behind all anonymous bids and sales, and reads again: the bytes are the same. It searches public answers, answers to sellers, refusals, logs, error reports, jobs and the history for private values. `test/milestone-6-races.test.ts` lets everyone write at once, and then checks the rules in the tables.

**Tests added:** about 1,370, now 5,657 in all. The permission table tries the new routes as 18 kinds of caller. The test of this milestone also reads every route as someone with an account who has no part in any deal. In the last review 134 rules were removed one at a time. A test failed for 116 of them, nine others were real gaps and have tests now, and the rest cannot be seen from outside.

**Review:** four reviewers checked the parts and found 27 problems. Four more checked the whole and found 24, and those who checked them refuted 2 and found 9 more. Other agents then tried each correction, and found 12 more. The two reviewers of the gate found 9, and trying the corrections brought 3 more. All are fixed or written down as known limits in DECISIONS.md. No name was public at any time. The most serious:

- By asking about bids that had just ended, a seller could learn which of them came from one person, and with luck who it was.
- A buyer who took a dispute back made us pay the seller of a card that an admin had taken down as a fake.
- Two unpaid purchases did not stop a bidder when the seller had ended the sales.
- When an admin corrected a card, everyone who looked for it heard nothing any more. The first correction let any seller write into the want lists of strangers. The second moved everyone who looked for the base card to the gold one, when a seller had typed the wrong name. Now the admin is asked whether there is a card with the old name too.

**Not finished on purpose:** want lists and price alerts for boxes (Q73). The order of listings by the number of bids. A page or a route that corrects or joins boxes, which needs SQL. A choice of which news someone gets, and news about payouts, plans, ratings and people who join a team. Prices from other markets: we only link to them (Q14). Nothing leaves the app (Q41).

**Not verified:** the second factor on a hosted Supabase project, and whether the terms of the linked markets allow the links.

**For M7:** `no-store` on all routes, not only the new ones. Rate limits also for searches, bids, reports and new conversations. A check that each refusal is explained at its route, before the contract is frozen. A switch that runs the app without payments: the founder wants those to be one of the last things, and today production does not start without them.

**For M8:** say before a cancel that a sale from a bid counts. Send the `offerId` with "sold" at the table. Use the id in the answer when a card was joined. Ask the admin whether there is a card with the old name too, before a card is renamed or joined.

**Open questions:** Q60 to Q73 in [DECISIONS.md](DECISIONS.md). Q41 stays the most important, and Q71 needs a yes, because it deletes old news.

**Gate:** the project manager agent said no twice. The first time this file counted 27 tests double and left out five requirements, and the reviewer found that people who looked for a base card were moved to the gold one. The second time a rare gap was in no document: a card did not get its number back when a list was wrong about it. All of it is corrected. The third check, with all 5,657 tests green on GitHub, said that M7 may start (2026-12-26).

**Next:** M7.

## M7 Harden (2026-12-27)

**Requirements:** the list of M7 in AGENTS.md section 11, and "Harden" in the build order of the PRD.

**What changed:**

- Limits for each person, for 15 kinds of requests, and by address for people who are not signed in. What one person can have at most, such as 25 open offers, holds exactly. Searches and imports take turns, so one person cannot stop the others.
- The API and the worker use a database user with few rights. It cannot change the tables, erase the history or make anyone an admin.
- The app runs without payments (`PAYMENTS=off`), and production only starts that way. `GET /v1/settings` tells the app what to hide.
- One image for any host. `/ready` and `/status` for the host and for a monitor. The API answers "try again" and not with an error while the database is full or has no connection left. Encrypted backups at another company, and a restore that CI tries with each change. A restore drill cannot replace the backups of production.
- The process that decodes photos of strangers is locked in, away from our keys.
- Names cannot pretend to be us. There is an alarm when an admin is suspended or does a lot in an hour. A second factor counts for 12 hours.
- Photo links are given again for half an hour, and a page does not wait for a slow photo server.
- GitHub checks our packages for known holes and the whole history for secrets, every day.
- The API is frozen as version 1.0.0: `apps/api/contract.json`. CI refuses a change that would break an app on someone's phone.

**The list of AGENTS.md, and what proves it:**

| Point | Proof |
| --- | --- |
| Dependency audit | `security.yml`, job packages |
| Secret scan | `security.yml`, job secrets |
| Authorization test for every endpoint | `apps/api/test/permissions.test.ts` as 21 kinds of caller, and `foreign-ids.test.ts` for every field that takes an id |
| Rate limits on sign-in | `npm run auth:check` on the real sign-in server |
| Rate limits on offers, messages and scans | `apps/api/test/too-many-requests.test.ts`, one test for each limited route |
| Upload type and size | `photos`, `pictures`, `evidence`, `spreadsheet` tests, and `npm run photos:check` on the real storage server |
| Backup and a tested restore | `npm run restore:check`, in CI |
| Load test | `npm run load`, below |
| Concurrency tests | the `-races` tests, `deals-together`, `most-at-once`, `purchase-simulation`, `test/restart.test.ts` |
| API contract frozen and published | `npm run openapi:check` in CI, and [contract.json](../apps/api/contract.json) in this public repository |
| RUNBOOK | [Deploy](RUNBOOK.md#deploy), [Roll back](RUNBOOK.md#roll-back), [Failed payments and alarms about money](RUNBOOK.md#failed-payments-and-alarms-about-money), [Disputes](RUNBOOK.md#disputes) |
| Signed off by a human | The founder, on 2026-12-28. [The list](SIGN_OFF.md) |

**The load test** of 2026-12-27, on a computer with 4 processors, with Postgres limited to 2 processors and 2 GB, as in the size Small of Supabase:

| | People do | Requests a second | Half within | 95 of 100 within | 99 of 100 searches within | Refused for a moment | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| The first show, 340 people | 23 things a second | 54 | 9 ms | 70 ms | 92 ms | 0 | all targets met |
| A weekend, 6,000 people | 100 things a second | 222 | 13 ms | 83 ms | 124 ms | 0 | all targets met |
| Too many people | 150 things a second | 325 | 100 ms | 1,438 ms | 3,009 ms | 21, only who looks | all targets met |

After each one nothing was lost, there twice or wrong: no card sold twice, and everybody who looks for a card was told of it. The numbers of people are guesses (Q79).

**Tests added:** about 1,320, now 6,975 in all. `test/milestone-7.test.ts` was written by an agent that had built none of M7. It runs the API and the worker as a host does, with the limited database user and without payments: a day at a show, people who ask too much, an attacker with an account, a worker that is killed, an API that stops, and the most that one person can have. 26 mistakes were planted one at a time, and each made it fail. CI also makes a backup and brings it back, runs the image with the settings of production, and kills a worker under load.

**Review:** six reviewers checked the parts and found 39 problems. Four more checked the whole and found 27, and those who checked them refuted one and found 7 more. The test of this milestone found one. Three reviewers then checked the corrections and found 13. All are fixed or written down as known limits in DECISIONS.md. Nobody got at private data or money. The most serious:

- After a restore drill, done as the RUNBOOK said, the daily backup saved the drill project and reported success. After a month no real backup would have been left.
- Going back to the version before, after a restore, started the app on the old project, while `/ready` said that all was well.
- The first correction of the restore could send a person past the photos, and the next backup would then have moved all of them to "deleted".
- When the disk of the database is full, the RUNBOOK named the wrong cause.
- A buyer could get past the 25 open offers by sending many at the same moment.

**Not finished on purpose:** parts 3 and 4 of the [list](SIGN_OFF.md), which need a real server. A page to delete an account (Q88). A check against bots at the sign-up (Q77).

**Not verified:** a real host with a proxy and its schedule, a hosted Supabase project (its limits for sign-in, its pooler, how it becomes read-only), real text messages and emails, a monitor that wakes a person, a place for backups at a real company, and Stripe.

**For M8:** ask `GET /v1/settings` at the start and hide everything about payments when they are off. Send later messages to `/threads/{threadId}/messages`. After 503 or 429 wait as long as `retry-after` says, and show the time when it is long. Send what was done offline one after the other, with the same `clientId`. Renew the sign-in after half an hour. Use a link to a photo again while it is valid. The API goes out before the web app, and back after it.

**Open questions:** Q74 to Q88 in [DECISIONS.md](DECISIONS.md). The most important before a pilot are Q41 (how people hear of an offer while the app is closed), Q75 (where the backups go) and Q77 (bots).

**Gate:** the project manager agent said yes at the first check, with all 6,975 tests green on GitHub (2026-12-27). A new reviewer took 26 corrections out one at a time, and a test noticed each. They found one gap, in a text of the RUNBOOK, which is corrected. AGENTS.md lets nothing start before M7 has passed, and that needs the signature. M8 starts all the same, on the founder's order of 2026-12-26 to build one milestone after the other.

**Next:** M8, the app.

## M8 The app (2026-12-28)

**Requirements:** the M8 row of AGENTS.md section 12, and what the PRD says about the app: "Booth sales and scans work offline and sync later" (section 7), and "Large photo, short title, big price, clean light layout, one app for phone and web" (section 4).

**What changed, the base:**

- The web server and the service worker (`apps/web`): one page for all screens, a strict policy, settings without a secret, an image of its own, and an app that opens without a connection.
- What all screens stand on: the client from the OpenAPI file, sign-in by code, the look, the parts, the texts of all refusals.
- API 1.1.0: times and a key for news in the settings, the owner of each shop, and phones that get news. Migration `0011_push`. The worker sends news to phones.
- `packages/slab`: the phone finds a slab in a photo with the same code as the server.
- Browser tests on the real API, worker, sign-in and photo servers (`npm run app:check`), with a job of their own on GitHub.

**Review of the base:** three reviewers found 30 problems. All were real, and all are fixed.

**The screens.** Each group was built by one agent, reviewed by a second one and corrected by a third:

- **Sign-in and account:** codes by mail and text message, the second contact, the second step of an admin, notices, blocks, news, news on the phone, installing. 15 findings.
- **Browsing:** all cards, one card, copies of a card, shows, tables, sellers, sold cards, the want list. 12 findings.
- **Deals:** offers, holds, messages, purchases, problems, ratings and bids from both sides. 21 findings. Payments only against our stand-in for Stripe.
- **Inventory and selling without a connection:** what is sold, added or photographed waits on the phone and goes out exactly once. 14 findings. A test with lost answers, killed browsers and two people on one phone compares the end with the database.
- **The shop and the admin pages:** a list of cards from a file, tables with a QR code to print, the team, profit and loss, plans and payouts; reports, disputes, people, cards and shows for admins, and a page for whoever runs a show. 18 findings.

- **Scanning, photos and the page of a card:** slabs and boxes with the camera, one after the other and also without a connection; a number pad for the price; front and back with the corners set by finger; typing a card in; opening a shop; everything about one card. 17 findings, one of them with money: a late answer could turn a price of $420 into $20 while somebody was typing.

All findings were real and are corrected. The documents for these parts are written, and a second agent has checked them against the code.

**Review of how a new version reaches a phone:** two reviewers found that a version could delete the files of the one after it, and that an iPhone could show "There is a new version" for ever. The page now asks the service worker in charge. Tried in Chromium and in the engine of Safari on Linux, not on an iPhone.

**Tests:** 8,203, and 468 in a browser.

**Tests that failed by chance:** on a busy machine 17 tests of a full run failed. Four agents went through all browser tests and slowed the phone and the API down on purpose. Most of it were tests that looked too early. They also found real mistakes of the app, which are corrected: buyers saw only the first 50 shows and sellers only the first 100; a phone that had slept took its own clock for wrong, and kept showing a hold that had ended; a double tap on "Load again" counted twice; a heart that was tapped too early was forgotten; and a page that was still loading while something changed could go on showing how it was before. Two tests of M7 were too strict as well: one asked Postgres only once whether a thief was thrown out, and one wanted an answer to every search at the first try in the middle of an attack. The API says "in a moment" then, and the app asks again (D35, D40). And tests in eleven files looked for private numbers in whole answers and logs, where a few digits can also be a part of a random id or a time. They look for them as values now, or with `findSecrets()` of `@app/db/testing`.

**The load test with what the app really asks for,** 2026-12-27, on the same computer as in M7. New is that each open app looks for news every half minute:

| | People do | Requests a second | Half within | 95 of 100 within | 99 of 100 searches within | Refused for a moment | Result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| The first show, 340 people | 34 things a second | 71 | 9 ms | 65 ms | 83 ms | 0 | all targets met |
| A weekend, 6,000 people | 150 things a second | 308 | 16 ms | 88 ms | 140 ms | 0 | all targets met |
| Too many people | 225 things a second | 429 | 136 ms | 3,003 ms | 3,158 ms | 445, only who looks | all targets met |

The first try of the first show said that two sellers were not told of a bid. The app was right: new bids show at the full hour, the sellers hear of them within five minutes, and the test had looked in the seconds between the two. It now asks when they were told last.

**The test of the milestone:** an agent who had built nothing wrote it. `milestone-8.spec.ts` plays the first show with two phones, from the sign-up to the sale and the money, with reception and without. Other new tests open each screen as each kind of person, hand one phone to a second person, and switch the phone off at random moments. They found three mistakes that all other tests had missed.

**Final review:** four agents looked at money, at private things, at bad networks and at every sentence of the app, and four others tried to refute what they found. 43 points were real, 11 of them serious. All are corrected, or written down as a known limit in DECISIONS. The serious ones:

- "It was another card" sold the other card without a question, also when somebody had it on hold.
- Pages about money kept their old numbers after an own change, so a sale could seem to be missing.
- A sale after closing time was saved as "Not at a show" for good.
- An online offer came back after the sign-in with another way to buy than the person had chosen.
- "Sign out on all my phones" let a lost phone go on for up to half an hour. The API now refuses it at once (`POST /v1/me/sign-out`, migration 0012).
- On a weak connection photos never arrived, a full phone sent nothing any more, one lost file left an empty page, and an offer on a full Wi-Fi waited without a word.
- Whoever followed a card that was "Coming soon" never heard that it was for sale, although the app promises it.
- When the phone went off while scanned cards were sent, one could be missing in the list and be added twice.

Agents who had not built the corrections checked each of them. They found 19 more points, 4 of them serious, mostly in the corrections themselves. A second round of checks found 14 in those, one of them serious: "Take it down" did not say that a colleague had been quicker, and the card stayed for sale. All of them are corrected, each with a test that was seen to fail before. `apps/api/contract.json` is frozen at version 1.1.0.

**The load test once more after the corrections,** 2026-12-28: all targets met again. The first show had 95 of 100 answers within 66 ms, and the weekend within 98 ms.

**The gate:** four checks, each by a project manager agent and a reviewer who were new. All tests of the app passed each time.

- First (0779b75), no: three rare gaps that the builders had named were in no document, three sentences of this page were not true, and three small differences from the prototype were missing in D45.
- Second (adea90e), no: the corrections had neighbours. "Take it down" for one card said nothing when it failed after its page was left, a seller who works alone could still read "Somebody on your team changed this", and the cost that an owner types about a sold card was forgotten. That one was new. So the causes were corrected and not only the cases: the app now remembers which changes were its own (`own-changes.ts`), and what could not be saved, shown, taken down or deleted about an own card is said on the next page after somebody has left.
- Third (2260063, e16c23c): the project manager agent said yes, and the reviewer did not. After "Show" for many cards the app could take a colleague's new price for its own change and overwrite it without a word. That was new as well. After "Show" and "Take down" for many cards that does not happen any more, and tests hold that. One rare way is left and stands in D44.
- Fourth (1473b2a), yes: the reviewer approved and the project manager agent said yes, with all 8,203 tests and 468 in a browser green on GitHub at the first try.

`typed-random.spec.ts` is new: sellers type, choose another card, save, take down, leave and come back in any order, while answers come late or get lost, the reception goes away and a colleague changes the same card. The version of the second check failed it in most runs, and while the corrections were built it found six more mistakes in them. What is left stands as known limits in D40 and D44.

**Next:** M9, the website. Its first small task is the rare way that is left in D44.

## M9 The website (2026-12-29)

**Requirements:** the M9 row of AGENTS.md section 12, and "Website: public pages, plans and sign-up" in the build order of the PRD.

**Finished so far:** the rare way that was left in M8. When a colleague had made the same change as this person, or changed the card between a lost answer and the next try, another change of theirs could be overwritten without a word. The app now shows both first. Three new tests in `typed.spec.ts` fail without it.

**The founder's brief of 2026-12-28:** the name is Dealt Cards, the pages are home, for sellers, for buyers, pricing and the waitlist, and nothing is launched yet. The founder chose one of two looks from pictures, and real card pictures in place of drawn ones. What was decided from it stands in D47.

**The base is finished** (D46 to D49):

- API 1.2.0: `POST /v1/me/terms`, `termsAgreed`, what card processing costs in the settings, `GET /v1/sitemap`, and a robots.txt. Migration 0013 adds two empty columns.
- The web server has the frame of the website and its two states, reads the public API with limits, checks the texts of a lawyer at its start and in CI, and leads from www and from an address of before to the present one.
- Two reviewers who had not built it found five points, and all are corrected with a test. The serious one was older than M9: answers that nobody reads could fill the memory of the API and stop it.
- 8,292 tests passed with the server half, and 1,206 unit tests and 228 in a browser with the web half.

**The pages** (D47 to D50), each part built by one agent and reviewed by another who had not built it. The reviewers found 25 points, and all are corrected with a test:

- Home, for sellers, for buyers, pricing and sign-up in both states, compared word for word and picture by picture with the design that the founder chose.
- The founder then changed the message, and its first words once more on 2026-12-29: the marketplace for card shows, with one place for inventory, deals, want lists and payments (D47). Words, titles and one picture changed, the look did not, and a test holds the new message.
- On 2026-12-29 the founder's own graded cards took the place of the drawn cards and those of 1888 in every picture (D47). The row on the page for buyers has five cards now, and a computer shows all of them at once. Three new tests look for data that a photo keeps in its file, for the names of the cards that are gone, and whether each card of the row stands in its middle. Two others then looked at the result. After that the last drawn cards went, backs that lay face down. On the table no slab lies flat any more, none is blurred, and the page fades none at its edge. A fourth test looks for the edges. On the same day the founder confirmed that all six cards and all photos are theirs, and the sixth one came in: a wide card of Kobe Bryant and Michael Jordan with two signatures. It is the last picture of the page for buyers and the one of the waitlist, and stands on the table and in the preview of a link. What a lawyer has to say is Q113.
- The waitlist: a form, limits, a clean-up after a year, and a page where an admin sees four numbers, downloads the list and takes somebody off. Migration 0014 adds its table.
- Public pages of cards, boxes and shows with their text for search engines, which stay out until somebody lets them in, and a sitemap.
- Terms and privacy: the texts of a lawyer are files, and the app asks for a yes as soon as there is one. There is none yet. [LAW.md](LAW.md) tells the lawyer what the software keeps and which rules it has.
- `test/app/milestone-9.spec.ts` goes from the first look at the website over the waitlist to an account on the day of the opening.

**The final review:** four agents who had built none of it looked at privacy, at words and looks, at the way of a visitor from the first page to an account, and at reliability and speed. They reported 18 points, 3 of them major. All are corrected with a test or stand as a known limit in D46 and D48. The three major ones: a picture that was cut off on wide windows, an app that had no inventory without reception after a new version, and requests that could fill the memory of the web server.

**Two more things came up on GitHub's machines:** a line of text could break somewhere else when our letters came late, and a test threw away the words of an error of Safari. Both are corrected (D47).

**Tried on real servers** (2026-12-29, branch `render-setup`, D51 there): the website and the app run at Render with a hosted Supabase project. Two test accounts went from the sign-in to a sale with a photo, an offer and another price.

**The last full run** (2026-12-29, GitHub, commit 617c7b8): 9,031 tests in 224 files and 584 in a browser, all green and none skipped.

**The gate:** GO of the project manager agent on 2026-12-29, after two times NO-GO. Missing were the list of what a person has to try, right first steps in the list for two phones, and a review of the last changes. That review found that the first line of the home page went under its picture on some windows, which is corrected with a test.

**The state of the website** (the founder, 2026-12-29): it asks people to join the waitlist. Whoever tests the app opens `/cards`.
