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
- Admins need a second factor. `ADMIN_SECOND_FACTOR=off` switches that off in staging, for as long as the app has no page for the code (M8). Production refuses it.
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

**Stripe has closed the account of a seller** (`payouts_need` is `support`). `GET /v1/admin/sellers?show=needs_us` lists them. Find out why first, in the Dashboard. When they may sell again, take the old account away. Their next `POST /v1/seller/onboarding` makes a new one, and nothing else has to be reset. When a transfer to them has no answer yet (`kind` is `transfer` and `status` is `sending` in `app.money_moves`), wait until a day after its `updated_at`: by then the app has found it, or Stripe has forgotten it.

```sql
with changed as (
  update app.seller_accounts set provider_account_id = null, updated_at = now()
  where id = '<seller id>' and payouts_need = 'support' returning id
)
insert into app.audit_log (action, entity, entity_id)
select 'seller.account_taken_away', 'seller_account', id from changed;
```

## Disputes

A buyer reports a card, and the seller has 3 days to answer. When the two do not agree, or nobody answers, the case waits for an admin. **It is the only thing that the app never ends by itself**, and both sides wait for their money. An alarm comes every day until it is decided. Until the app has pages for it (M8), an admin uses three calls:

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
- **The reason is `check`:** the 48 hours are over, and one of the two is suspended or we have taken the item down. See `status` of `buyer` and `seller`, and `itemRemovedAt` of the sale. `GET /v1/admin/items/<itemId>` then says why. The buyer has not complained, perhaps because they do not know. Decide who should have the money. Both sides only read that we look at it, so do not write more in the note.
- **`address_required`:** the seller has no address for a return. Ask them to add one, or choose another decision.
- **`own_deal`:** another admin has to do it. That is why there are two ("Accounts" below).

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

The answer lists `conflicts`: cards that sellers had typed in with another player. Both stay in the catalog, and whoever looked for the typed one still does. The list has the number, unless an admin had confirmed the typed card before: then the card of the list is not added.

- **The list had the wrong number:** correct its card first and then confirm the typed one (`PATCH` with the card as it is), so that it gets the number back. When the correction says `409 same_card`, join the card of the list to that one with `"oldNameExists": true`, and then confirm. With `false` the typed one does not get its number back.
- **The list had the wrong player:** correct the player, and join the typed card to the one of the list.
- Until then whoever types the name for an item or a want does not get the typed card. Only the search finds it.

Look at `joined` too: rows that became one card with several players.

The columns "Autograph" and "Rookie" take yes, no or nothing. Other names such as "Auto" and "RC" work too. The list wins: it also changes cards that are in the catalog already, from a seller or from an older list (`confirmed` and `updated`). An empty cell changes nothing. So a list can be sent again after someone has added these columns.

- Yes for an autograph means that the maker sells it as signed by hand: on the card, on a sticker or as a cut. Printed signatures ("Facsimile") are a no.
- Yes for a rookie card means that the maker marks it so, also on parallels and inserts. First Bowman cards are not rookie cards.
- Where a card has several players in rows of their own, one yes is enough. A no counts only when all of its rows say no.
- The warnings `maybe_autograph` and `maybe_rookie` name rows where only the name of the insert, variation or parallel sounds like one. Nothing is set for them. Look them up and fill in the column.

## Correct the catalog

- **A card with a mistake:** `GET /v1/admin/cards?state=typed` lists what sellers typed in and nobody has checked. `PATCH /v1/admin/cards/<id>` with the whole card corrects it, or confirms it when nothing is wrong. All open offers and bids for it are closed, for good, unless only capitals or accents change. When it gets another name, say with `oldNameExists` whether there is a card with the old name too. Often there is: a seller has the gold parallel and typed the name of the base card. With `true`, everyone who looks for the old name still does. With `false`, their wants go along, and nobody can bring them back. When you do not know, say `true`.
- **Two cards that are the same:** `409 same_card` names the other one, and `GET /v1/admin/cards/<id>` shows similar ones. `POST /v1/admin/cards/<wrong one>/join` with `{"intoCardId": "<right one>", "oldNameExists": false}`. Items, bids and wants go over, and the open bids of the wrong one end. Its old link gives the right one, and so does its old name when someone adds an item or a want. When the two have another player, that person is asked first. The search only knows the right name. If there is a card with the old name too, say `"oldNameExists": true`. Then only the items, the bids and the old link go over. The old name is free again for the card that really has it, and wants stay. When both cards have the same number and differ in the player at most, it is one card, and the answer does not matter.
- **Take a join back.** Only by hand, and best soon: items that were added since stay with the other card, and so do wants and old bids. Closed bids and offers do not come back. Cards that were joined to this one before come back to it too. If it stops with `cards_one_for_everyone`, somebody has listed a card with the old name since. Then the join stays. When a list had taken the number of this card, whoever looked for it has to add it again from its page.

  ```sql
  begin;
  select id from app.items where card_id = (select into_card_id from app.card_joins where id = '<old card id>')
    order by id for update;
  select pg_advisory_xact_lock(5203377145019264);
  create temporary table undone on commit drop as
    select j.id, j.into_card_id, l.before as card, l.after -> 'freedNamesOf' as freed
    from app.card_joins j join app.audit_log l on l.entity = 'card' and l.entity_id = j.id
    where j.id = '<old card id>' and l.action = 'card.joined'
    order by l.created_at desc limit 1;
  delete from app.card_joins where id in (select id from undone);
  update app.card_joins j set identity_key = j.identity_key || '|' || j.id from undone
  where j.identity_key = undone.card ->> 'identityKey';
  insert into app.cards (id, identity_key, sport, brand, year, set_name, insert_name, card_number, variation,
    parallel, player, maker_code, is_autograph, is_rookie, search_words, extra_words, source, created_by)
  select id, card ->> 'identityKey', card ->> 'sport', card ->> 'brand', card ->> 'year', card ->> 'setName',
    card ->> 'insertName', card ->> 'cardNumber', card ->> 'variation', card ->> 'parallel', card ->> 'player',
    card ->> 'makerCode', (card ->> 'isAutograph')::boolean, (card ->> 'isRookie')::boolean,
    array(select jsonb_array_elements_text(card -> 'searchWords')), (card ->> 'extraWords')::smallint,
    case card ->> 'source' when 'seller' then 'admin' else card ->> 'source' end, (card ->> 'createdBy')::uuid
  from undone;
  update app.card_joins j set into_card_id = undone.id from undone
  where j.into_card_id = undone.into_card_id and j.id in (
    with recursive last_join as (
      select distinct on (entity_id) entity_id as id, after ->> 'intoCardId' as into_id
      from app.audit_log where entity = 'card' and action = 'card.joined'
        and entity_id not in (select id from app.cards) order by entity_id, created_at desc
    ), back as (
      select id from last_join where into_id = '<old card id>'
      union select l.id from last_join l join back on l.into_id = back.id::text
    ) select id from back);
  update app.card_joins j set identity_key = left(j.identity_key, -37) from undone
  where undone.freed ? j.id::text and j.identity_key like '%|' || j.id
    and not exists (select from app.cards c where c.seller_id is null and c.identity_key = left(j.identity_key, -37))
    and not exists (select from app.card_joins k where k.identity_key = left(j.identity_key, -37));
  update app.items i set card_id = undone.id, version = version + 1 from undone
  where i.card_id = undone.into_card_id and undone.card -> 'itemIds' ? i.id::text;
  insert into app.audit_log (action, entity, entity_id) select 'card.join_undone', 'card', id from undone;
  commit;
  ```

- **A box with a mistake,** once other sellers use it (before that the seller can correct it). First let the app make its search words, with all the right values:

  ```bash
  node -e "import('./packages/domain/src/index.ts').then(({ boxWords }) => console.log('{' + boxWords({
    sport: 'baseball', brand: 'Topps', year: '2024', name: 'Chrome', boxType: 'hobby_box' }).join(',') + '}'))"
  ```

  ```sql
  begin;
  select id from app.items where sealed_product_id = '<box id>' order by id for update;
  select pg_advisory_xact_lock(5203377145019264);
  update app.sealed_products set brand = 'Topps', year = '2024', name = 'Chrome', box_type = 'hobby_box',
    search_words = '<the line from above>', source = 'admin', updated_at = now()
  where id = '<box id>';
  update app.bids set status = 'expired', ended_because = 'card_corrected', ended_at = now(), updated_at = now()
  where sealed_product_id = '<box id>' and status = 'open';
  update app.offers set status = 'expired', expired_because = 'item_changed', updated_at = now()
  where status = 'open' and item_id in (select id from app.items where sealed_product_id = '<box id>');
  insert into app.audit_log (action, entity, entity_id) values ('box.corrected', 'sealed_product', '<box id>');
  commit;
  ```

  Unlike with a card, nobody hears that their bid or offer is over. Run this first, and write to them:

  ```sql
  select u.handle, 'bid' as what from app.bids b join app.users u on u.id = b.buyer_id
  where b.sealed_product_id = '<box id>' and b.status = 'open'
  union all
  select u.handle, 'offer' from app.offers o join app.users u on u.id = o.buyer_id
  where o.status = 'open' and o.item_id in (select id from app.items where sealed_product_id = '<box id>');
  ```

  The result can name anonymous bidders. Do not copy it anywhere.

## Bids and news

- **A seller cannot accept a bid** (`409 accepting_paused`): in the last 30 days they have accepted two bids and then not sold, because they cancelled, did not send the card, or sold it to someone else. Accepting shows them who has bid, so this is on purpose. It ends by itself. A sale whose payment had failed does not count. When the bidder pays at the table, the app has to send the `offerId` with "sold", and then the first five a month do not count either. Offers still work.
- **A person cannot bid:** they have a payment that failed, or two purchases in 30 days that ended unpaid. That counts too when the seller ended the sale after the card was declined. It does not when the bank only wanted to ask the buyer, when the buyer paid at the table, or when the money came after all.
- **The bids on a card look old:** everyone sees them as they were at the last full hour, the sellers too (D31).
- **Past prices, feed and market page** read the sales themselves. They have no job and no copy. To take an invented sale out everywhere, take its item down.
- **These jobs catch up by themselves** after the worker was down, and tell nobody twice:

  | Job | When | What |
  | --- | --- | --- |
  | `bids.tell` | every 5 minutes | Tells sellers of new bids for cards that they have, once everyone sees these |
  | `listings.changed` | after a change | Tells who looks for a card, or follows it. When it has failed for good, the next change of the price sends it again |
  | `follows.tell` | minute 41 | Tells who follows a seller of new cards |
  | `reports.find` | minute 17 | Looks for the same certificate twice, and for photos of other slabs |
  | `news.send` | every minute | Gives news to the services in the list `notifiers`. The list is empty, so it only ticks the news off (Q41) |
  | `news.clean` | 09:19 UTC | Deletes news that is older than 90 days (Q71) |

- **Add a service for messages (Q41):** write an adapter for `Notifier` (`packages/providers`) and put it into the list in `apps/worker/src/main.ts`. Send text messages only to people who have agreed to them: a confirmed phone number is not a yes, and nothing stores one yet.

## Shows

- **Add a show:** an admin calls `POST /v1/shows` with its time zone and local hours. `organizerHandle` names someone who can run this show and no other.
- **A country changes its rules for the clock:** save the future shows there again with `PATCH /v1/shows/<id>` and the same days. The stored moments come from the old rules.
- **Two sellers say that they have the same table:** the roster of the show marks both. The organizer confirms one.

## Search

- **An item does not show in the search, but it should:** compare it with `app.listings`. A trigger writes that table with each change of the item. To write a listing again: `delete from app.listings where item_id = '<item id>'`, then take the item down and publish it again.
- **A local database from before M3** has cards without search words, and `npm run db:migrate` refuses it. Start over as below.
- **After a change of the rules for words** (`packages/domain/src/search-words.ts`), a migration has to write the words of all cards and boxes again.

## Reports

People report items, messages, persons and ratings, and our own check adds two kinds of cases. Nothing happens by itself: an admin decides. Until the app has pages for it (M8), an admin uses the calls below. Notes, messages and answers are private: never copy them into a ticket, a chat or a log.

An error report with the type `AdminAlarm` says once a day, at 14:17 UTC, how much waits, for example `reports.4-answers.1-oldestHours.30`. `GET /v1/admin/overview` says it at any time, with the disputes and the sellers who need us.

1. `GET /v1/admin/reports`: one line for each reported thing, the oldest first. `isYours` means that another admin has to do it.
2. `GET /v1/admin/reports/<reportId>`: what each person wrote and saw, how often they were right before (`decided` and `upheld`), and the thing as it is now. The open reports come first, 1,000 at most. It is written down who looked. An item that its seller has made private says nothing any more: what people saw is in `listing`.
3. `GET /v1/admin/reports/<reportId>/conversation`: only for a message, and only when the message alone is not enough. It ends with the last open report. This is written down too.
4. `POST /v1/admin/reports/<reportId>/decision` with the ids of the reports that you have read:

   ```json
   { "reportIds": ["..."], "decision": "remove", "reason": "fake", "note": "The font on the label is not the one of PSA." }
   ```

| Decision | What happens |
| --- | --- |
| `none` | Nothing. The reports are closed |
| `remove` | The item or the rating is taken down |
| `warn` | The person only gets a notice |
| `suspend` | The person is locked out, see "Accounts" below |

All but `none` need a reason and a note, which the person reads. When the item or the rating is down already, or the person is locked out, `remove` and `suspend` only close the reports as right, and nobody reads the new note. To say something more, choose `warn`. **Never write that somebody has reported them, or who.** With a message, do not name the conversation: the other side would be the only one it could be. The reporter hears nothing. Several reports of one seller are often one rival.

- **After an item is taken down** nobody finds it, and its open offers are closed. A link to a photo that someone has open still works for up to an hour (see "Photos" when a picture has to go at once). The seller keeps the item and can correct it, but not publish it, also not as another item with the same certificate. Admins see it as it was when it was taken down, and not what the seller has changed since. **A sale that runs goes on.** The seller is not paid: 48 hours after the delivery the case comes to "Disputes" with the reason `check`, and the list does not have it before that. When the buyer reports a problem it comes earlier, once the seller contests it or does not answer in time, and the buyer cannot take it back. **A sale that is completed already is paid,** also when the payout still waits: only a refund at Stripe stops that. To stop a paid sale before that, give the buyer all the money back in the Stripe Dashboard ("Every day" above).
- **Without a report:** `POST /v1/admin/items/<itemId>/removal` and `POST /v1/admin/ratings/<ratingId>/removal`, with `{"reason": "...", "note": "..."}`. Take a rating down for an insult or personal data, never because it is bad.
- **Answers:** each notice can be answered once, also by someone who is suspended. `GET /v1/admin/notices?status=answered` lists what waits, with what each is about: `item`, `rating`, or the case in `reportId`. Without a `reportId` an admin did it without a report. What came in about the person later was not the reason. `POST /v1/admin/notices/<id>/decision` with `{"decision": "keep", "note": "..."}` or `withdraw`. Withdrawing undoes it: the item or the rating is put back, or the person can come in again. An item stays private until the seller publishes it. It also works before anyone has answered.
- **`same_cert`:** two sellers show the same certificate. The case is about the one who published it later, but either can have the fake. Compare the photos of both (`otherItemId` in `listing`).
- **`photo_of_other`:** a photo shows the number of a slab that someone else sells, so it is probably copied. A sticker of a shop on the slab can cause it too.
- What an admin has decided about these two never comes back for the same item.

## Every week

**Sales between the same two people.** Someone can sell to a friend at a made-up price, and the price shows on the page of the card. This lists who has traded one card three times or more in 90 days. A person looks at it, and the app never does: a rule about pairs would show who the anonymous buyers are. What is clearly made up, take the item down: the sale then disappears from the feed and the prices at once.

```sql
select seller.handle as seller, buyer.handle as buyer, i.card_id, i.grader, i.grade, count(*) as sales,
  min(s.charged_cents) as lowest_cents, max(s.charged_cents) as highest_cents, array_agg(i.id) as items
from app.sales s
join app.items i on i.id = s.item_id
join app.seller_accounts a on a.id = s.seller_id
join app.users seller on seller.id = a.owner_user_id
join app.users buyer on buyer.id = s.buyer_id
where s.channel = 'online' and s.state = 'completed' and i.removed_at is null
  and s.completed_at > now() - interval '90 days'
group by 1, 2, 3, 4, 5 having count(*) >= 3
order by sales desc;
```

The result names anonymous buyers. Do not copy it anywhere.

## Measures of the pilot

PRD section 9 names three. Whether 7 of 10 sellers want to use it again, only they can say. For the other two the period is 90 days, and both are lower bounds.

- **10% of offers become sales.** Each negotiation counts once, with its last offer. An offer that a bid became is not one of them. A sale at the table without an offer in the app is missing.

  ```sql
  select count(*) as negotiations, count(*) filter (where is_sold) as sold,
    round(100.0 * count(*) filter (where is_sold) / nullif(count(*), 0), 1) as percent
  from (
    select exists (
      select from app.sales s where s.offer_id = o.id and s.state not in ('cancelled', 'refunded')
    ) as is_sold
    from app.offers o
    where o.status not in ('open', 'countered') and o.bid_id is null
      and o.created_at > now() - interval '90 days'
  ) ended;
  ```

- **Under 5% of listings are wrongly shown as available.** Found out later: the seller cancelled the online sale, sold the card to someone else or did not send it, a sale at the table reached us more than an hour later, or we took the listing down because the card was gone. A sale whose payment had failed does not count. Nobody tells us of a card that was sold elsewhere.

  ```sql
  with shown as (
    select count(*) as listings from app.items
    where first_listed_at > now() - interval '90 days' or app.is_listed(visibility, sale_state)
  ), wrong as (
    select item_id from app.sales
    where created_at > now() - interval '90 days' and (
      (ended_because in ('cancelled_by_seller', 'sold_at_booth', 'not_shipped') and not exists (
        select from app.audit_log c where c.entity = 'sale' and c.entity_id = sales.id
          and c.after ->> 'change' = sales.ended_because and c.before ->> 'paymentState' = 'failed'))
      or (channel = 'booth' and created_at > sold_at + interval '1 hour'))
    union
    select item_id from app.notices
    where created_at > now() - interval '90 days'
      and kind = 'item_removed' and reason = 'gone' and status <> 'withdrawn'
  )
  select listings, (select count(*) from wrong) as wrong,
    round(100.0 * (select count(*) from wrong) / nullif(listings, 0), 1) as percent
  from shown;
  ```

## Accounts

- **Make someone an admin.** There is no other way on purpose. **Before the pilot there have to be two:** nobody can decide about their own case, so with only one admin a report about them or a dispute in their own deal waits for good.

  1. They sign up like everyone else.
  2. They add a second factor. This comes first: until there is one, whoever knows the password could add their own. The app has no page for it before M8. Until then these are three requests to Supabase Auth. `$AUTH_URL` is that of the environment, `$KEY` its `AUTH_PUBLISHABLE_KEY`, and `$TOKEN` the access token of a sign-in.

     ```bash
     ask() { curl -sS "$AUTH_URL$1" -H "apikey: $KEY" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d "$2"; }
     ask /factors '{"factor_type": "totp", "friendly_name": "phone"}'
     ```

     The answer has the `id` of the factor, and a secret under `totp`. They type the secret into an app for such codes, such as Google Authenticator. Nobody else may see it. Then, with a code that the app shows:

     ```bash
     ask /factors/<factor id>/challenge '{}'
     ask /factors/<factor id>/verify '{"challenge_id": "<id of the answer before>", "code": "123456"}'
     ```

     The last answer has a new access token. `GET /v1/me` with it says `"hasSecondFactor": true`. After each new sign-in with the password, the last two requests are needed again.
  3. A person runs this on the database. It changes nothing for someone without a second factor.

     ```sql
     with changed as (
       update app.users set is_admin = true
       where handle = '<handle>' and exists (
         select from auth.mfa_factors f where f.user_id = users.id and f.status = 'verified')
       returning id
     )
     insert into app.audit_log (action, entity, entity_id, after)
     select 'user.admin_granted', 'user', id, '{"isAdmin": true}' from changed;
     ```

- **403 `second_factor_required`:** an admin has signed in with the password only. Without the code they have no more rights than everyone else.
- **An admin has lost their phone:** make sure that it is really them. Then `delete from auth.mfa_factors where user_id = '<user id>'` takes the old factor away, and they add a new one. Take their admin rights away until then:

  ```sql
  with changed as (
    update app.users set is_admin = false where id = '<user id>' and is_admin returning id
  )
  insert into app.audit_log (action, entity, entity_id, before, after)
  select 'user.admin_revoked', 'user', id, '{"isAdmin": true}', '{"isAdmin": false}' from changed;
  ```

- **Lock someone out:** an admin calls `PATCH /v1/admin/users/<handle>` with `{"status": "suspended", "reason": "scam", "note": "..."}`. The person reads the note and can answer once ("Reports" above). It works from their next request, and for the staff of their seller account too. Their open bids end, and do not come back when they are let in again. **Their sales go on,** and `GET /v1/admin/users/<handle>` lists them with their dates: a card that is paid and not sent is refunded after 5 days, and one that was sent waits for an admin after the delivery. `{"status": "active"}` lets them in again and takes the notice back. A ban in the Supabase dashboard alone does not stop a token that is still valid, for up to an hour.
- **Find out who changed something:** the table `app.audit_log` has changes of status, level, trust, admins, sellers and staff, what admins did, and who has read a report, a conversation or a dispute. Sign-ins and changes of an email address, phone number or password are in Supabase's own log, `auth.audit_log_entries`.

  ```sql
  select l.created_at, actor.handle as who, l.action, l.entity, l.entity_id, l.before, l.after
  from app.audit_log l left join app.users actor on actor.id = l.actor_id
  where l.entity_id = '<id of the person, item, offer, sale, card or report>' order by l.created_at;
  ```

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
