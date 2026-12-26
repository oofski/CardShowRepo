# Runbook

M7 adds deploy, rollback and failed payments.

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

- `APP_ENV`, `DATABASE_URL`, `SENTRY_DSN`, `AUTH_URL`, `AUTH_PUBLISHABLE_KEY`, `STORAGE_URL`, `SUPABASE_SECRET_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_SUPPRESS_NOTICES=true` and `APP_URL` are required. `SUPABASE_SECRET_KEY` opens everything in the project, and the two secrets of Stripe move money. They belong in the secret store of the host and nowhere else.
- The API and the worker do not start with `APP_ENV=production` until a person allows real payments (Q12). Staging works, with test keys.
- The database connection always uses TLS and checks the certificate. For Supabase, put its certificate in `DATABASE_CA_CERT`.
- Use Supabase's direct connection, or its session pooler on port 5432. Never the transaction pooler on port 6543: it breaks the migration lock and the job queues.

## Set up the Supabase project

Not done yet. When it is created, a person sets this in its dashboard:

- Signing key: ES256, as the key in use. With the old shared secret (HS256) every sign-in is refused. In a project that still has that secret, "Migrate JWT secret" only adds the new key on standby. "Rotate keys" puts it to use.
- "Confirm email" and phone confirmation: on. Otherwise verification level 1 proves nothing.
- Anonymous sign-ins and the OAuth server: off. The Data API: off (decision D3).
- [Audit logs](https://supabase.com/docs/guides/auth/audit-logs): written to the project database. "Find out who changed something" below needs them.

The API checks the first two at every start. It logs `Supabase Auth is not set up right` and reports it. It cannot see that a key is only on standby, or that `AUTH_URL` is not the address that the tokens name. So sign in once after a change here, and check that `GET /v1/me` does not answer 401.

## Stripe

Stripe charges the cards of buyers, holds the money until a sale is over, pays the sellers, and sells our plans. Everything here is in test mode: no real card, no real money. The app refuses a live key everywhere, until a person allows real payments (Q12).

Not done yet. Nobody has tried these steps with a real account, so names in Stripe's Dashboard can differ a little.

### Set it up, once

It costs nothing. Only a person can do it.

1. Make an account at [dashboard.stripe.com](https://dashboard.stripe.com): country United States, two-step sign-in on. Do **not** switch on live payments.
2. Create a sandbox (a separate account for tests) and call it `dev`. For staging, create a second one later. Do everything below inside the sandbox.
3. **Connect** lets us pay sellers. Open it and start: we are a marketplace, buyers pay us, we pay the sellers, and sellers use the Express dashboard and Stripe's own pages.
4. In the settings of Connect, accept that **we cover the losses**: when a seller owes money and cannot pay, we do. Without it Stripe makes no seller accounts. If Stripe wants to know who you are, do that too.
5. **Our own payouts: manual.** Open the balance or payout settings and change the schedule from daily to manual. The money of the sellers is in our balance until a sale is over. With a daily schedule Stripe sends it to our bank, and then sellers cannot be paid and buyers cannot get a refund.
6. Billing, failed payments: try again automatically, and cancel the subscription after the last try.
7. Developers, API keys: copy the **secret** key. It starts with `sk_test_`. Put it into `STRIPE_SECRET_KEY`, in `.env` on a developer's machine and in the secret store for staging. Never into a chat, an email or GitHub.
8. Run `npm run stripe:prepare` with the settings of that environment. It makes the prices of the two plans and the page where sellers manage their plan. Then it says what is still wrong. It can run again at any time, and has to after a change of a price in `packages/config/src/business.ts`. Whoever has a plan already keeps the old price.
9. Tell Stripe where to report what happens (a webhook). For staging: Developers, webhooks, add a destination.
   - Events from: your account.
   - Payload style: **thin**. The other style contains personal data, and we refuse it.
   - Events: exactly the list that `npm run stripe:prepare` prints.
   - Address: `https://<address of our API>/v1/webhooks/stripe`.
   - Stripe then shows a signing secret, `whsec_...`. It goes into `STRIPE_WEBHOOK_SECRET`.

On a developer's machine, install the [Stripe CLI](https://docs.stripe.com/stripe-cli) instead of step 9 and leave this running. It prints the `whsec_...` for `.env`:

```bash
stripe listen --all-thin --forward-to localhost:3000/v1/webhooks/stripe
```

### Try it

`npm run stripe:check` pays, refunds and more with test cards, and compares Stripe with the stand-in of our tests. It needs the test key in `.env`. Run it after an update of the package `stripe`, and before a release. It cannot run with a live key.

To become a test seller, open the link that `POST /v1/seller/onboarding` gives. These values are from Stripe's documentation: code by SMS `000-000`, last four digits of the social security number `0000`, date of birth `1901-01-01`, address `address_full_match`, bank routing number `110000000`. Stripe can refuse the way back to a page without https. Then set `APP_URL` to any https address.

### When something is wrong

The API looks at Stripe at every start, and logs and reports what is not set up right. An error of Stripe shows as its type and its code. Never copy more from Stripe into a ticket or a chat: its answers can hold names, email addresses and secrets.

| Code or message | What to do |
| --- | --- |
| `StripeConnectionError`, `StripeAPIError` | Stripe is away or slow. The app tries again. See [status.stripe.com](https://status.stripe.com) |
| `StripeAuthenticationError`, `StripePermissionError` | The key is wrong, was taken back, or is a restricted one without enough rights |
| `account_creation_liability_unacknowledged`, `account_creation_identity_verification_incomplete`, `connect_profile_not_submitted` | Steps 3 and 4 are not finished, so sellers cannot sign up |
| `price_not_set_up`, `portal_not_set_up` | Run `npm run stripe:prepare` |
| `balance_insufficient` on a transfer | Our balance is too low. Look at step 5 first |
| `balance_insufficient` on taking money back | The seller has been paid out already. The app tries again |
| `idempotency_error` | A mistake in our code: the same key for two different requests. Report it |
| Webhooks get a 400 | The secret belongs to another destination, or the payload style is not thin |

### Every day

- **Give a buyer the money back.** The way depends on where the sale is:

  | The sale | Who does it |
  | --- | --- |
  | Paid, not sent | The seller cancels it in the app |
  | Sent, or received less than 48 hours ago | The buyer reports a problem in the app. The seller or an admin ends it with a refund |
  | Later | You, in the Stripe Dashboard. The app follows by itself, and takes the share of the seller back |

  In the Dashboard give back **all of it, never a part**. The app has no refund of a part, and a person then has to sort out what the seller gets (see `partly_refunded` below). When a refund by hand fails, do nothing: the app sends its own. Only the alarm `refund_failed` needs you.
- **A bank takes money back (Stripe calls it a dispute):** answer in the Dashboard, before its date. Without an answer it is lost. An answer costs a fee that only comes back when we win, so leave small sales alone. More in "Cases at the bank" below. What comes as an alarm is in "Alarms about money".
- **Give a plan back:** in the Dashboard, refund the payment and cancel the subscription at once. A refund alone does not end the plan.

## Alarms about money

The app settles nearly everything by itself: it looks at Stripe again and repeats what got no answer. What only a person can settle comes as an error report. Messages of errors never leave the app, so the report only has a code.

**One sale.** Each comes once for each sale. The same word stands next to it:

```sql
select s.id, s.state, s.payment_state, m.kind, m.problem, m.provider_ref, m.amount_cents, m.updated_at
from app.money_moves m join app.sales s on s.id = m.sale_id
where m.problem is not null order by m.updated_at desc;
```

| Code | What to do |
| --- | --- |
| `refund_failed` | Our refund came back, for example because the card was closed. The buyer has to be paid in another way: write to them, and pay by hand. The sale stays on `refund_pending`, because the app only believes a refund at Stripe, so note in the ticket that it is settled |
| `refunded_twice` | The buyer has got the money twice, once from us and once by hand. Ask for it back |
| `partly_refunded` | Somebody gave back a part in the Dashboard, and nobody has decided who bears it (Q57). What to do depends on `payment_state`, see below. **Never pay the seller before you have looked at it** |
| `taken_after_the_end` | The card was charged after the sale had ended. The app gives it back by itself. Look whether it did |
| `payment_does_not_fit` | The payment has another amount than the sale, or belongs to another one. This is a mistake in our code. Do not send the card, and report it |
| `not_taken_back` | The buyer has the money back, and the seller could not return their share in 30 days. It is our loss (Q53) |
| Another word, such as `amount_too_large` | Stripe refused the payment before any bank was asked. When it did not even want to make it, the sale has ended and the item is free again. Otherwise the buyer has a day to use another card. Look the word up at Stripe: it can be a mistake of ours |

**After `partly_refunded`,** look at `payment_state` with the query above:

| `payment_state` | What to do |
| --- | --- |
| `paid` | The sale still runs. Wait until it is `payout_pending`. A transfer now would not be seen, and nobody would take it back if the buyer returns the card later |
| `payout_pending` | The seller waits, and gets nothing by themselves. Give back the rest in the Dashboard, or pay the seller by hand as below |
| `paid_out` | The seller has had their full share before the part went back. Do not pay them again. The part is our loss, unless they agree to something else |

**Pay a seller by hand,** only while the sale is `payout_pending`. The Dashboard cannot say which sale a transfer is for, so use the Stripe CLI. The app finds the transfer by the id of the sale, within minutes, and the sale is over. The page of the seller and their profit report still show the full share. Not tried on Stripe itself yet.

```bash
stripe transfers create --amount=<cents> --currency=usd --destination=<acct_... of the seller> --transfer-group=<sale id>
```

**All together,** once a day at 14:23 UTC, with the type `MoneyAlarm`. The code counts, for example `refunds.2-disputes.1`. When the worker is down at that time, there is none that day.

| Word | What waits |
| --- | --- |
| `charges`, `refunds` | For more than a day |
| `transfers` | A seller waits for more than 30 days. Either Stripe cannot pay them (`payouts_need` in `app.seller_accounts`), or a part was refunded by hand (`partly_refunded` above) |
| `failed` | Somebody still waits for money that could not be moved. See the codes above |
| `bank_cases` | A bank wants an answer within 3 days |
| `disputes`, `oldestHours` | Disputes that wait for an admin, and for how long the oldest one has waited |

**A plan,** with the type `PlanProblem`. The code ends with the id of the subscription at Stripe.

| Code | What to do |
| --- | --- |
| `no_row`, `came_back` | A seller pays for a plan that the app does not give them. Refund it, and cancel the subscription in the Dashboard. It also happens when staging and a developer share one sandbox |
| `paid_and_ended` | The seller paid in the moment in which we ended the plan. Refund it |
| `unknown_price` | The subscription has a price that we do not know. The seller keeps the plan they had. Run `npm run stripe:prepare` |

**Stripe has closed the account of a seller** (`payouts_need` is `support`). Find out why first, in the Dashboard. When they may sell again, take the old account away. Their next `POST /v1/seller/onboarding` makes a new one, and nothing else has to be reset. When a transfer to them has no answer yet (`kind` is `transfer` and `status` is `sending` in `app.money_moves`), wait until a day after its `updated_at`: by then the app has found it, or Stripe has forgotten it.

```sql
with changed as (
  update app.seller_accounts set provider_account_id = null, updated_at = now()
  where id = '<seller id>' and payouts_need = 'support' returning id
)
insert into app.audit_log (action, entity, entity_id)
select 'seller.account_taken_away', 'seller_account', id from changed;
```

## Disputes

A buyer reports a card, and the seller has 3 days to answer. When the two do not agree, or nobody answers, the case waits for an admin. **It is the only thing that the app never ends by itself**, and both sides wait for their money. An alarm comes every day until it is decided. Until the admin pages in M6, an admin uses three calls:

1. `GET /v1/admin/disputes`: what waits, the oldest first.
2. `GET /v1/admin/disputes/<id>`: the notes and photos of both, the parcels, and any case at the bank. It is written down who opened one. Notes, photos and tracking numbers are private: never copy them into a ticket, a chat or a log.
3. `POST /v1/admin/disputes/<id>/decision` with `{"decision": "refund", "note": "..."}`. Both sides read the note.

| Decision | What happens |
| --- | --- |
| `refund` | The buyer gets everything back and keeps the card. Final |
| `return` | The buyer has 7 days to send the card back, and then gets everything back. Without a parcel the seller is paid. Only once for each sale |
| `complete` | The seller is paid. Final |

- **"It never came":** open `trackingUrl`, the public page of the carrier. Compare the town and the day with `sentTo`. Delivered there speaks for the seller, no scan at all for the buyer. The seller can have mistyped the number, and can still correct it in the app: give them a day to look. `shipments` keeps each number, and `replacedAt` says when it was corrected. A new number that only came after the dispute was opened needs a closer look.
- **What came back is wrong** (`answer` is `contest` after a return): `refund` or `complete`. A second return is not possible.
- **The reason is `check`:** the 48 hours are over and one of the two is suspended, see `status` of `buyer` and `seller`. Nobody has complained, but the suspended one cannot speak. Decide who should have the money. Both sides only read that we look at it, so do not write more in the note.
- **`address_required`:** the seller has no address for a return. Ask them to add one, or choose another decision.
- **`own_deal`:** another admin has to do it. With only one admin nobody can, so make a second one ("Accounts" below).
- **Take down a rating,** for an insult or personal data, never because it is bad:

  ```sql
  with removed as (
    update app.ratings set removed_at = now(), updated_at = now()
    where sale_id = '<sale id>' and side = 'buyer' and removed_at is null returning id
  )
  insert into app.audit_log (action, entity, entity_id) select 'rating.removed', 'rating', id from removed;
  ```

  `side` is who wrote it.

## Cases at the bank

A buyer can ask their bank for the money, up to about 120 days after they paid. Stripe calls it a dispute. It is not one of ours, and the bank decides, not we. The deal goes on meanwhile, but the seller is not paid. A card that was not sent yet must stay, unless the bank only asks (`is_refundable`).

- **What is open,** with the date until which a person has to answer in the Stripe Dashboard. Without an answer it is lost:

  ```sql
  select c.provider_ref, c.respond_by, c.amount_cents, c.reason, c.is_refundable, s.id as sale, s.state,
    s.payment_state
  from app.chargebacks c join app.sales s on s.id = c.sale_id
  where c.status = 'open' order by c.respond_by;
  ```

- **What to send:** the tracking number (`app.shipments`) and what the two wrote to each other. For a small sale an answer costs more than it brings.
- `is_refundable` is true: the bank only asks. When the buyer is right, give them all the money back, see "Every day" above. That ends the case too.
- **Lost:** the sale becomes `refunded` by itself, and the app tries to take the money back from the seller.

The error reports with the type `BankCaseAlarm` need a person. Their code says what it is:

| Code | What to do |
| --- | --- |
| `unknown_status` | Stripe uses a word that the app does not know, such as `prevented`. The seller is not paid until the case is over. Look at it in the Dashboard. When the buyer has the money back, the app finds out by itself and ends the sale. Otherwise ask Stripe. It comes again each hour |
| `other_amount` | The bank asks for another amount than the buyer paid. When it is lost the whole sale counts as refunded, so settle the rest with both by hand |
| `refunded_already` | We have given the money back too, or are just doing it. Send the proof of the refund, or the buyer gets it twice |
| `case_of_no_sale` | It is about a plan, or a payment that was made by hand |

## Photos

- **First set-up, and after a change of the limits:** run `npm run storage:prepare` with the settings of the environment. It makes the private bucket `photos`. The API checks the bucket at every start and logs `Supabase Storage is not set up right`.
- **A photo stays on `processing`:** many photos can be waiting in front of it, a worker does about one a second. Otherwise look for `job failed` with the queue `photos.process`. A photo without a job is marked as failed within 20 minutes. The seller can send another one at any time.
- **Photos do not show, but the rest works:** Supabase Storage does not answer. The inventory leaves the links out.
- **Someone's photo has to go at once:** delete it through the API, or delete the folder `photos/<photo id>` in the bucket. A copy in Supabase's CDN can show for about a minute more.
- **Memory:** a worker does two photos at a time, and needs up to about 600 MB for each.

## Add a checklist to the catalog

An admin sends a CSV file to `POST /v1/admin/cards/import?source=<name of the list>`. Try it with `dryRun=true` first. Only use a list that we have the right to use.

The answer lists `conflicts`: cards that sellers had typed in with another player. Both stay in the catalog. Look at `joined` too: rows that became one card with several players.

The columns "Autograph" and "Rookie" take yes, no or nothing. Other names such as "Auto" and "RC" work too. The list wins: it also changes cards that are in the catalog already, from a seller or from an older list (`confirmed` and `updated`). An empty cell changes nothing. So a list can be sent again after someone has added these columns.

- Yes for an autograph means that the maker sells it as signed by hand: on the card, on a sticker or as a cut. Printed signatures ("Facsimile") are a no.
- Yes for a rookie card means that the maker marks it so, also on parallels and inserts. First Bowman cards are not rookie cards.
- Where a card has several players in rows of their own, one yes is enough. A no counts only when all of its rows say no.
- The warnings `maybe_autograph` and `maybe_rookie` name rows where only the name of the insert, variation or parallel sounds like one. Nothing is set for them. Look them up and fill in the column.

## Shows

- **Add a show:** an admin calls `POST /v1/shows` with its time zone and local hours. `organizerHandle` names someone who can run this show and no other.
- **A country changes its rules for the clock:** save the future shows there again with `PATCH /v1/shows/<id>` and the same days. The stored moments come from the old rules.
- **Two sellers say that they have the same table:** the roster of the show marks both. The organizer confirms one.

## Search

- **An item does not show in the search, but it should:** compare it with `app.listings`. A trigger writes that table with each change of the item. To write a listing again: `delete from app.listings where item_id = '<item id>'`, then take the item down and publish it again.
- **A local database from before M3** has cards without search words, and `npm run db:migrate` refuses it. Start over as below.
- **After a change of the rules for words** (`packages/domain/src/search-words.ts`), a migration has to write the words of all cards and boxes again.

## Reports

Until the admin page in M6, someone with access to the database reads them (Q45). Nothing tells them that there is a new one. Notes and messages are private: never copy them into a ticket, a chat or a log. Never tell the reported person who sent the report.

- **What is open,** the oldest first. `listing` is what everyone saw of an item when it was reported. `about` is the owner of the seller account, or who wrote the message.

  ```sql
  select r.id, r.created_at, r.subject, r.reason, r.note, reporter.handle as reporter,
    person.handle as about, m.body as message, m.thread_id, r.listing
  from app.reports r
  join app.users reporter on reporter.id = r.reporter_id
  join app.users person on person.id = r.reported_user_id
  left join app.messages m on r.subject = 'message' and m.id = r.subject_id
  where r.closed_at is null
  order by r.created_at;
  ```

- **The rest of the conversation,** only when the message alone is not enough to decide, and only for a reported message:

  ```sql
  select m.number, writer.handle, m.created_at, m.body
  from app.messages m join app.users writer on writer.id = m.sender_id
  where m.thread_id = '<thread_id>' order by m.number;
  ```

- **What can be done:** suspend the person, see "Lock someone out" below. That takes all their items out of the search, and nobody can write to them. One item or message cannot be removed yet.
- **Close it** after the decision. The same person can then report the same thing again.

  ```sql
  with closed as (
    update app.reports set closed_at = now(), updated_at = now(), decision = 'none'
    where id = '<report id>' and closed_at is null returning id
  )
  insert into app.audit_log (action, entity, entity_id)
  select 'report.closed', 'report', id from closed;
  ```

## Accounts

- **Make someone an admin:** they sign up first. Then a person runs this on the database. There is no other way on purpose.

  ```sql
  with changed as (
    update app.users set is_admin = true where handle = '<handle>' returning id
  )
  insert into app.audit_log (action, entity, entity_id, after)
  select 'user.admin_granted', 'user', id, '{"isAdmin": true}' from changed;
  ```

- **Lock someone out:** an admin calls `PATCH /v1/admin/users/<handle>` with `{"status": "suspended"}`. It works from their next request, and for the staff of their seller account too. A ban in the Supabase dashboard alone does not stop a token that is still valid, for up to an hour.
- **Find out who changed something:** the table `app.audit_log` has changes of status, level, trust, admins, sellers and staff. Sign-ins and changes of an email address, phone number or password are in Supabase's own log, `auth.audit_log_entries`.
- **Many 503 answers with the code `unavailable`:** Supabase Auth does not answer. People who are signed in can go on for about 10 minutes.

## Change the database

1. Edit `packages/db/src/schema`. Export every table from `index.ts`.
2. Run `npm run db:generate -- --name <what_changes>` and read the SQL. When you rename a column it asks a question, so it needs a person at a terminal.
3. Commit the migration with the schema change. CI fails when one is missing.
4. If another branch added a migration first, merge that branch. Then delete the folder `packages/db/migrations`, run `git checkout <that branch> -- packages/db/migrations`, and generate yours again. Do not edit `meta/_journal.json`. If you had already run your old migration locally, start over locally (below).

Run `npm run db:migrate` before starting the new version. On production a person does this (AGENTS.md section 2).

## Stop

Both services finish their work on SIGTERM and exit within 8 seconds. Give them at least 10 before killing them.

## Made-up data locally

`npm run db:seed` adds sellers, cards, items, shows and booths to the local database, for someone who wants to look at something. It takes a few seconds. It refuses a database that is not on this computer, and one that has items already. Nothing has a photo, and nobody can sign in as one of these sellers.

## Start over locally

This deletes your local database:

```bash
docker compose down --volumes
```
