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

- `APP_ENV`, `DATABASE_URL`, `SENTRY_DSN`, `AUTH_URL`, `AUTH_PUBLISHABLE_KEY`, `STORAGE_URL` and `SUPABASE_SECRET_KEY` are required. The last one opens everything in the project, so it belongs in the secret store of the host and nowhere else.
- Until M5 the API does not start with `APP_ENV=production`, because payouts are a stand-in. Staging works.
- The database connection always uses TLS and checks the certificate. For Supabase, put its certificate in `DATABASE_CA_CERT`.
- Use Supabase's direct connection, or its session pooler on port 5432. Never the transaction pooler on port 6543: it breaks the migration lock and the job queues.

## Set up the Supabase project

Not done yet. When it is created, a person sets this in its dashboard:

- Signing key: ES256, as the key in use. With the old shared secret (HS256) every sign-in is refused. In a project that still has that secret, "Migrate JWT secret" only adds the new key on standby. "Rotate keys" puts it to use.
- "Confirm email" and phone confirmation: on. Otherwise verification level 1 proves nothing.
- Anonymous sign-ins and the OAuth server: off. The Data API: off (decision D3).
- [Audit logs](https://supabase.com/docs/guides/auth/audit-logs): written to the project database. "Find out who changed something" below needs them.

The API checks the first two at every start. It logs `Supabase Auth is not set up right` and reports it. It cannot see that a key is only on standby, or that `AUTH_URL` is not the address that the tokens name. So sign in once after a change here, and check that `GET /v1/me` does not answer 401.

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
    update app.reports set closed_at = now(), updated_at = now()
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
