# Backend Build Instructions for AI Agents

Companion to the Final PRD dated 2026-12-25. Save the PRD as `docs/PRD.md` in the repository. The PRD says WHAT; this file says HOW. Requirement IDs (LIST-1, DEAL-5 and so on) refer to the PRD.

To use: put this file at the repository root as `AGENTS.md` (and `CLAUDE.md` if using Claude Code), then tell the lead agent: "Read AGENTS.md and docs/PRD.md. Start milestone M0."

---

## 1. Mission and order

1. Build the backend (M0 to M6).
2. Harden it (M7). Nothing else starts until M7 passes.
3. Front end (M8).
4. Public website (M9).

Do not build UI before M8, apart from generated API documentation.

## 2. Ground rules for every agent

1. Work on one task from the current milestone at a time, on its own branch, with one pull request.
2. A task is done only when tests, lint and type check pass in CI and the reviewer agent approves.
3. Write the failing test first for money, permissions, reservations and state changes.
4. Money is integer cents with a currency code. Never floating point.
5. Times are stored in UTC.
6. Fees, limits, expiry windows and plan prices live in configuration.
7. Authorization is enforced on the server for every request.
8. Never commit secrets. Never log tokens, ID data, addresses or message bodies.
9. Do not scrape third-party sites. Use a data source only with confirmed permission.
10. Do not invent answers to [Open] items. Build an interface with a manual or stub implementation and record the question in `docs/DECISIONS.md`.
11. Check current official documentation before using any library or provider API. Use the latest stable version and pin it in the lockfile.

**Ask a human before:** creating paid accounts, using live payment keys, running a production migration or deploy, deleting data, changing a [Decided] requirement, or adding a paid dependency.

## 3. Agent team

| Agent | Owns | Must not |
| --- | --- | --- |
| Lead | Task breakdown, order, `docs/PROGRESS.md`, handoffs | Write feature code |
| Data | Schema, migrations, seeds, search indexes | Change API behavior |
| API | Endpoints, validation, auth, OpenAPI file | Edit payment logic |
| Catalog | Card identity, imports, scan matching, grader lookups | Guess a card match |
| Payments | Provider integration, fees, payouts, subscriptions, webhooks | Touch live keys |
| Reviewer | Reviews every pull request against this file and the PRD | Approve its own code |
| Security and QA | Threat checks, permission tests, load and concurrency tests | Weaken a test to make it pass |

Each agent's task brief contains: goal, requirement IDs, files it may change, acceptance tests, and what is out of scope. Run agents in parallel only when their files do not overlap. Only one migration may be in progress at a time.

## 4. Stack [Proposed]

The engineering team may swap a choice before M0; record why in `docs/DECISIONS.md`.

| Need | Choice |
| --- | --- |
| Language | TypeScript, strict mode, Node LTS |
| API | Fastify, Zod validation, generated OpenAPI |
| Database | PostgreSQL (Supabase) |
| Data access | Drizzle ORM with SQL migrations |
| Sign-in | Supabase Auth: email and phone |
| Photos | Supabase Storage, signed uploads, resized copies |
| Jobs | pg-boss |
| Search | Postgres full-text search plus `pg_trgm` |
| Payments | Stripe Connect; Stripe Billing for plans |
| Errors and logs | Sentry, structured JSON logs |
| Tests and CI | Vitest, real Postgres in tests, GitHub Actions |

One deployable API plus one worker. No microservices.

```
/apps/api          routes, plugins
/apps/worker       jobs
/packages/domain   pure business rules (fees, state machines)
/packages/db       schema, migrations, seeds
/packages/providers payments, graders, comps (interfaces + adapters)
/docs              PRD.md, DECISIONS.md, PROGRESS.md, RUNBOOK.md
```

## 5. Data model

All tables have `id` (UUID), `created_at`, `updated_at`.

| Table | Key columns |
| --- | --- |
| users | email, phone, handle, display_name, verification_level (0-3), is_adult, status |
| seller_accounts | owner_user_id, plan, provider_account_id, payouts_enabled |
| seller_members | seller_id, user_id, role (owner, staff) |
| cards | brand, year, set_name, card_number, variation, parallel, player, sport, source |
| sealed_products | upc (unique), brand, year, name, box_type |
| items | seller_id, card_id or sealed_product_id, serial, grader, grade, cert_number, price_cents (null = Ask me), cost_cents, visibility, sale_state, ships, version |
| item_photos | item_id, kind (front, back, other), storage_key |
| shows | name, venue, starts_at, ends_at, organizer_user_id |
| booths | show_id, seller_id, table_number |
| offers | item_id, buyer_id, amount_cents, shipping_paid_by, channel, status, expires_at, parent_offer_id |
| bids | card_id, grader, grade, buyer_id, amount_cents, is_anonymous, payment_method_ref, status, expires_at |
| reservations | item_id, buyer_id, source_type, source_id, expires_at, released_at |
| sales | item_id, seller_id, buyer_id, price_cents, channel (booth, online), shipping_paid_by, app_fee_cents, processing_cents, payment_state, show_id |
| shipments | sale_id, carrier, tracking_number, shipped_at, delivered_at, signature_required |
| disputes | sale_id, reason (damaged, fake, wrong_item), status, decision |
| dispute_evidence | dispute_id, user_id, storage_key, note |
| messages | thread_type, thread_id, sender_id, body |
| ratings | sale_id, rater_id, ratee_id, stars, comment |
| comps | card_id, grader, grade, source, price_cents, sold_at, license_ref |
| follows, want_items, price_alerts, blocks, reports | user links |
| expenses | seller_id, show_id, amount_cents, note |
| webhook_events | provider, event_id (unique), processed_at |
| audit_log | actor_id, action, entity, entity_id, before, after |

Required constraints:
- At most one active reservation per item (partial unique index where `released_at` is null).
- One rating per rater per sale.
- Non-negative money columns.
- Flag, do not block, two live items with the same grader and cert number.

## 6. State machines

Implement these as pure functions in `packages/domain`. Reject any transition not listed. Write each change to `audit_log`.

**Item visibility:** `private`, `teaser`, `next_show`, `live`. The seller may move freely between them while `sale_state` is `available`. "Published" means anything except `private`.

**Item sale_state:**
`available -> reserved -> sold -> shipped -> delivered -> completed`
`reserved -> available` (expired, cancelled, payment failed)
`shipped | delivered -> disputed -> completed | refunded`
Booth sale: `available | reserved -> completed`.

**Offer:** `open -> accepted | countered | declined | withdrawn | expired`. A counter closes the parent and creates a child.

**Bid:** `open -> accepted | withdrawn | expired`.

**Payment:** `none -> processing -> paid -> payout_pending -> paid_out`, or `failed`, `refunded`.

**Accept (offer or bid), in one database transaction:** lock the item row, confirm it is `available`, create the reservation, set states, expire competing offers on that item, enqueue the charge. Call the payment provider outside the transaction, with an idempotency key. If the charge fails or needs buyer action, give the buyer a short window, then release the item.

A bid targets a card, grader and grade, not one item. The accepting seller chooses the matching item.

## 7. Fees [PAY, section 6 of PRD]

```
processing = round(charge_total * 0.029) + 30        // config
free plan:  seller_deduction = max(round(item_price * 0.04), processing)
paid plans: seller_deduction = processing
booth sale: seller_deduction = 0
```
`charge_total` includes shipping when the buyer pays it. Test cases for a free seller, no shipping: $10 gives 59 cents; $100 gives $4.00; $500 gives $20.00. Ask a human to confirm the rounding and shipping treatment before launch.

## 8. Online payment flow [Proposed]

1. Seller onboards through Stripe Connect, which handles identity and bank details.
2. Buyer saves a payment method with a SetupIntent.
3. On acceptance, create an off-session PaymentIntent.
4. Hold funds on the platform. Transfer to the seller after delivery plus 48 hours with no open dispute.
5. An open dispute blocks the transfer.
6. Verify webhook signatures and process each event once.

Confirm the charge type, holding time limits, refunds, chargebacks and sales tax with Stripe documentation and a qualified adviser. Test mode only until a human approves.

## 9. API surface (`/v1`)

| Area | Endpoints |
| --- | --- |
| Account | `GET/PATCH /me`, `POST /seller`, `POST /seller/onboarding`, staff invites |
| Catalog | `GET /cards`, `GET /cards/{id}`, `POST /scan/cert`, `POST /scan/upc` |
| Inventory | `POST/GET/PATCH/DELETE /items`, `POST /items/bulk`, `POST /items/import`, photo upload URLs |
| Browse | `GET /listings`, `GET /listings/{id}`, `GET /shows`, `GET /shows/{id}/booths` |
| Offers | `POST /items/{id}/offers`, `POST /offers/{id}/accept`, `counter`, `decline`, `withdraw` |
| Bids | `POST /bids`, `POST /bids/{id}/accept`, `withdraw`, `GET /cards/{id}/market` |
| Sales | `POST /items/{id}/mark-sold`, `GET /deals`, `POST /sales/{id}/shipment`, `GET /feed` |
| Trust | `POST /sales/{id}/dispute`, `POST /sales/{id}/rating`, `POST /reports`, `POST /blocks` |
| Messages | `GET/POST /threads/{id}/messages` |
| Reports | `GET /seller/pnl`, `GET /cards/{id}/comps` |
| Billing | `POST /subscriptions`, `POST /webhooks/stripe` |
| Admin | verification review, dispute decisions, listing removal |

Public responses must never contain: cost, profit, private items, phone, email, address, or the identity of an anonymous bidder or buyer. Test this for every public endpoint.

## 10. Integrations

- **Graders:** one `GraderProvider` interface. PSA has a public API with 100 free calls a day, so cache results and queue lookups. Read its agreement first. Other graders: manual entry until permitted access is confirmed. A match is recorded as "cert found", never "authentic".
- **Card checklists [Open]:** CSV import plus manual entry, with a `source` on every record.
- **Comps [Open]:** `CompsProvider` interface. Start with a stub returning outbound links, then our own completed sales.

## 11. Milestones and acceptance

| ID | Build | Passes when |
| --- | --- | --- |
| M0 | Repo, CI, local database, config, health check, error reporting | A fresh clone runs with one command and CI is green |
| M1 | Accounts, roles, verification levels, seller accounts | Permission tests cover every role |
| M2 | Catalog, items, photos, scan, CSV import, bulk publish, plan limits | 100 items import; a free seller cannot publish a 51st; private items are invisible to others |
| M3 | Search, listings, shows, booths | Results under 1 second with 100,000 seeded listings |
| M4 | Offers, counters, reservations, booth sales, messages, expiry jobs, profit and loss | 50 simultaneous accepts on one item give exactly one reservation |
| M5 | Stripe test mode, payouts, shipping, disputes, ratings, subscriptions | Full test purchase, refund and dispute pass; repeated webhooks change nothing |
| M6 | Bids, market view, sales feed, comps, alerts, admin | Anonymous identity never appears in public responses |
| M7 | Harden: see below | All items checked and signed off by a human |

**M7 hardening:** dependency audit; secret scan; authorization test for every endpoint; rate limits on sign-in, offers, messages and scans; file upload type and size checks; backup and a tested restore; load test; concurrency tests; API contract frozen and published; `docs/RUNBOOK.md` covering deploy, rollback, failed payments and disputes.

## 12. Front end and website (after M7)

- **M8 app:** Next.js, mobile-first, installable, using a client generated from the OpenAPI file. Screens: All cards, Booths, Card, Sell, Inventory, Deals. Follow the clickable prototype. Add offline queueing for scans and booth sales.
- **M9 website:** home, how it works, plans, show pages, sign-up, terms and privacy (written or reviewed by a lawyer), search-friendly public card pages.

## 13. Status report format

After each task, the lead updates `docs/PROGRESS.md`: task, requirement IDs, what changed, tests added, open questions, next task. State failures plainly. Never mark a task done with a failing or skipped test.
