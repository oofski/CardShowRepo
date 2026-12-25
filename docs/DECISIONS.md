# Decisions and open questions

## Open questions

These need an answer from a person. The column on the right says what we do until then.

Q1 and Q2 are answered: see D8 and D9.

### Needed before M2 (catalog and inventory)

| # | Question | Until answered |
| --- | --- | --- |
| Q3 | LIST-4 aims for 100 slabs in under 10 minutes, but a free PSA account allows [100 lookups a day](https://www.psacard.com/publicapi/documentation) for the whole app. One seller would use it all. PSA sells higher limits on request. Do we ask for a price? | Items are saved at once, and the PSA check waits in a queue |
| Q4 | LIST-3 [Decided] lets every seller tease items. The plan table [Proposed] lists teasers under the $30 plan. Can free sellers tease? | Yes, because LIST-3 is decided |
| Q5 | Do teasers and "next show" items count toward the free limit of 50? | Yes. AGENTS.md section 6 says published means anything except private |
| Q6 | Where does the card checklist database come from? (PRD section 11) | CSV import and manual entry, with a source on every record |

### Needed before M4 (offers and sales)

| # | Question | Until answered |
| --- | --- | --- |
| Q7 | An item is held for buyer A, and the seller sells it at the booth to buyer B. AGENTS.md section 6 allows it. Does A get a message, and does it count against the seller? | Allowed, and written to the audit log |
| Q8 | How long does a buyer get to fix a failed payment? AGENTS.md says "a short window" | Not set. It goes in `packages/config/src/business.ts` |

### Needed before M5 (payments)

| # | Question | Until answered |
| --- | --- | --- |
| Q9 | The fee table covers card processing only. When the app sets its own prices, Stripe Connect also [charges the app](https://stripe.com/connect/pricing) $2 a month per active seller and 0.25% + 25¢ per payout. On a $10 sale by a free seller the app keeps nothing after processing, so it would lose about 27¢ plus the $2. Is that acceptable, is there a minimum price, or does the seller pay it? Confirm the rates with Stripe first | Fees as written in the PRD |
| Q10 | Fee rounding, and whether the 4% should apply to shipping (AGENTS.md section 7 asks for a human check) | As in AGENTS.md: rounded to the cent, 4% on the item price only |
| Q11 | PAY-3 asks for a signature on "high-value cards". From what price? | Not set |
| Q12 | Sales tax and payment liability: who advises us? (PRD section 10) | Stripe test mode only |

### Needed before M6 (market view)

| # | Question | Until answered |
| --- | --- | --- |
| Q13 | The card page shows comps to everyone, but the plan table lists comps under the $30 plan. Who sees them? | Not decided |
| Q14 | Which comps provider allows this use, and at what cost? (PRD section 11) | Outbound links only |

### Any time

| # | Question |
| --- | --- |
| Q15 | Product name, budget, team size, launch date (PRD section 11). The code uses the neutral name `@app` |
| Q16 | Where will the API and worker run? Needed for M7 |

## Gaps in the data model

AGENTS.md section 5 needs these additions to meet its own rules. The Data agent makes them in the milestone shown, unless someone objects.

| Milestone | Gap | Addition |
| --- | --- | --- |
| M1 | D9 and the Admin area need admins, but no table says who is one | `users.is_admin`, set directly in the database at first |
| M1 | Section 9 has staff invites, but `seller_members` needs a user who already exists | A `seller_invites` table |
| M2 | A certificate check must be cached and recorded as "cert found" (section 10), but no table holds the result | A `cert_lookups` table, one row per grader and certificate number |
| M2 | Ground rule 4 wants a currency code with every amount. No table has one | `currency` on tables with money, `USD` only |
| M4 | An accepted online offer is charged like a bid, but only `bids` stores a payment method | `offers.payment_method_ref` |
| M4 | The fee depends on the shipping amount when the buyer pays it (section 7), but it is not stored | `shipping_cents` on `offers` and `sales` |
| M4 | DEAL-3 lets buyers appear anonymous in the sales feed, but only `bids` stores that choice | `is_anonymous` on `offers` and `sales` |

## Decisions

### D1. Stack: as proposed in AGENTS.md section 4 (2026-12-25)

These parts were left open or changed.

| Part | Choice | Why |
| --- | --- | --- |
| Node | 26, the active LTS | Runs TypeScript directly. No build step, and the code that is tested is the code that runs |
| Packages | npm workspaces | Comes with Node, so a fresh clone needs nothing else |
| Lint | oxlint with type-aware rules | We need the rules that catch a forgotten `await`. typescript-eslint does not support TypeScript 7 yet. Upgrade `oxlint` and `oxlint-tsgolint` together |
| Format | oxfmt | Same project as the linter |
| Drizzle | 0.45 | The latest stable version. 1.0 is a release candidate |
| Fastify | 5 | Same. 6.0 is a release candidate |

### D2. Two packages more than the layout in AGENTS.md (2026-12-25)

`packages/config` and `packages/observability`. The API and the worker both need them, and `packages/domain` must stay pure.

### D3. Tables live in the schema `app`, not in `public` (2026-12-25)

Supabase serves tables in `public` through its own HTTP API unless Row Level Security is set up on each. That would bypass the authorization in our API (ground rule 7). Also turn that API off in the Supabase project when it is created.

### D4. Local development uses plain Postgres 17 (2026-12-25)

The same major version as Supabase. M1 needs a local Supabase Auth, and the Data agent chooses then between the Supabase CLI and a stub.

### D5. Error messages are left out of logs and error reports (2026-12-25)

Outside development. Database errors quote the values of a query, such as an address, and ground rule 8 forbids logging those. We keep the type, code, table, stack trace and request id. The list of what may pass is in `packages/observability/src/safe-error.ts`.

### D6. Migrations are a separate step, under a lock (2026-12-25)

`npm run db:migrate` updates our tables and the job queues. The API and the worker never change the database structure, so they can run without the right to.

### D7. Jobs can run twice (2026-12-25)

pg-boss repeats a job after a crash or a lost connection. Every handler must check the state in the database first, and calls to Stripe need an idempotency key.

### D8. Everyone confirms at sign-up that they are 18 or older (founder, 2026-12-25)

Buyers and sellers alike, as part of creating the account. The PRD (DEAL-10) asked this only for offers, bids and messages. We ask for a confirmation, not a date of birth. The minimum age is a setting, and each account stores when it was confirmed and for which age, so `users` gets those two columns instead of `is_adult`. 18 is also the age that Stripe [requires](https://support.stripe.com/questions/age-requirement-to-create-a-stripe-account) for most accounts that receive payouts.

### D9. The rules for the trusted level are settings (founder, 2026-12-25)

The founder decides later how a seller earns level 3 and loses it. Until then the automatic rules are off and an admin sets the level by hand. Turning a rule on is a change in `packages/config/src/business.ts`, not in feature code.
