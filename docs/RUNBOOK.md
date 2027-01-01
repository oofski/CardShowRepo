# Runbook

**Something is wrong right now**

- **The app does not work:** [The site is down at a show](#the-site-is-down-at-a-show) · [What people notice](#what-people-notice) · [The database is full](#the-database-is-full) · [Somebody holds a lock](#somebody-holds-a-lock) · [Someone floods us](#someone-floods-us) · [Find the cause of an error](#find-the-cause-of-an-error)
- **After a new version, or data is gone:** [Roll back](#roll-back) · [A migration failed](#a-migration-failed) · [Restore](#restore)
- **Somebody got in:** [An admin account was taken over](#an-admin-account-was-taken-over) · [A key got out](#a-key-got-out)
- **On phones:** [A sale is missing](#a-sale-is-missing) · [This phone cannot read what waits](#this-phone-cannot-read-what-waits) · [Somebody cannot sign in](#somebody-cannot-sign-in) · [The app is broken on phones](#the-app-is-broken-on-phones) · [News does not reach a phone](#news-does-not-reach-a-phone)
- **Money:** [Failed payments and alarms about money](#failed-payments-and-alarms-about-money) · [Disputes](#disputes) · [Cases at the bank](#cases-at-the-bank) · [Stripe](#stripe)
- **People and cards:** [Reports](#reports) · [Accounts](#accounts) · [Photos](#photos) · [Bids and news](#bids-and-news) · [Search](#search)

**Planned work**

- **A new version:** [Changes that the owner asks for](#changes-that-the-owner-asks-for) · [Deploy](#deploy) · [Change the app](#change-the-app) · [Change the API](#change-the-api) · [Change the database](#change-the-database) · [Updates](#updates) · [Load](#load)
- **Set it up:** [Set up the Supabase project](#set-up-the-supabase-project) · [The door for the team](#the-door-for-the-team) · [Testing mode](#testing-mode) · [Settings](#settings) · [Host](#host) · [The address of the caller](#the-address-of-the-caller) · [Connections](#connections) · [Backup](#backup) · [The check against bots](#the-check-against-bots) · [Payments on and off](#payments-on-and-off)
- **On your own computer:** [Try real photos of slabs](#try-real-photos-of-slabs) · [Made-up data locally](#made-up-data-locally) · [Start over locally](#start-over-locally)
- **Look after it:** [Is it working?](#is-it-working) · [Every week](#every-week) · [Restore drill](#restore-drill) · [Shows](#shows) · [Add a checklist](#add-a-checklist-to-the-catalog) · [Correct the catalog](#correct-the-catalog) · [Call the API as an admin](#call-the-api-as-an-admin) · [Measures of the pilot](#measures-of-the-pilot)

There is no host and no Supabase project yet. The commands below ran on one machine with our images, unless a line says "not tried".

**"Try again" on this page** stands for three sentences of the app: "The app is very busy. We try again.", "It still does not work. Try again.", and "No connection.", which people also read when we do not answer.

## The site is down at a show

**Switch off the Wi-Fi of your phone and open `https://<the API>/status`.** Then find what you see in this table.

| You see | What it is | What to do |
| --- | --- | --- |
| Three times `ok`, and the app works on your phone too | The Wi-Fi of the hall | Tell people to use mobile data. There is nothing to repair |
| Three times `ok`, but the app does not open on a phone that has never had it | The web app, or the way to it. Whoever has the app already goes on | Start the web app again: the last lines in [Host](#host). If it ends at once, `docker logs web-<version>` names the setting that is wrong |
| No answer at all | The host, or the API | Restart the API there. If it does not come back, look at the status page of the host |
| `"database":"read_only"` | Its disk is nearly full. People can look, but nobody can save anything or sign in | [The database is full](#the-database-is-full) |
| `"database":"down"` | Supabase, or the way to it | Look at [status.supabase.com](https://status.supabase.com). A restart does not help. All green there? Then open `/ready`. If it says `migration`, our tables are not there or the app has no rights to them: [Deploy](#deploy), step 4. If not, look in the log of the API for the last line `the database does not answer`, and for the `code` in it. `28P01`: somebody has changed the password of the app, so put the right one into [`DATABASE_URL`](#settings). `53100`: [The database is full](#the-database-is-full). `53300` or `XX000`: this API gets no connection, see [Connections](#connections) |
| `"worker":"late"` | The worker is gone | Restart the worker. If it ends again at once, look for a `code` in the last line of its log. `migration_missing`: somebody put a version out without its migration, and `/ready` of the new API says `migration` too. Go to [Deploy](#deploy), step 4. `25006` or `53100`: [The database is full](#the-database-is-full). Selling goes on without it. Photos and news wait, and nothing is lost |
| `"jobs":"late"`, and the worker is `ok` | It has more to do than it can, mostly photos | Wait. A restart does not make it faster. If it gets worse, search its log for `job failed` |
| All `ok`, but nobody can sign in, and admins get "try again" | Supabase Auth is away | Look at [status.supabase.com](https://status.supabase.com), and wait. Who is signed in goes on for up to an hour, and nobody has to sign in again afterwards. The app needs up to a minute and a half to notice that Supabase is back. **Do not restart the API:** a new one does not know the keys for the sign-ins, and then they cannot go on either |
| All `ok`, but new pictures are missing, and nobody can add a photo | Supabase Storage is away | Look at [status.supabase.com](https://status.supabase.com), and wait. Everything else works |
| All `ok`, but people get "try again" when they save something | Somebody holds a lock in the database | [Somebody holds a lock](#somebody-holds-a-lock) |
| All `ok`, but people read "That was a lot in a short time", or get "try again" when they look | Too many ask at once | [Someone floods us](#someone-floods-us) |

**Did it begin right after a new version?** Then do not look for the reason now: [Roll back](#roll-back).

**What to tell the sellers meanwhile:** go on selling, and tap "Sold at booth" in the inventory as always. The phone keeps each sale with its price and its time, and sends it when we are back ([A sale is missing](#a-sale-is-missing)). **Nobody may delete the app or its data meanwhile.** Whoever cannot open the app writes down card and price, and taps "Sold at booth" later. That sale then has the later time. Offers and held cards end by the clock, also while everything is down.

**Who is called:** ______ (phone ______). **Who else can deploy:** ______. An alarm that reaches nobody is none, so fill this in before the first show.

## Is it working?

**Open `/status`.** One monitor asks it once a minute and wakes a person. Sentry's free plan has one, and it is not set up yet.

| Check | Meaning |
| --- | --- |
| `GET /status` returns 200 | The database, the worker and its jobs are well. On 503 it names what is not: see the table above. `worker` is late after five minutes without a sign of life, `jobs` when one is due for more than ten. An answer is kept for 15 seconds, so look twice after a repair. A new worker needs up to a minute. It does not ask Supabase Auth, Storage or Stripe |
| `GET /ready` returns 200 | The API can take requests: it reaches the database, and the migration of its version has run. The host asks this every 10 seconds. On 503 it sends traffic elsewhere, but does not restart: a restart fixes neither a database nor a migration. It says nothing about the worker, because a dead worker must not take the API away. It is also `ready` while the database is read-only, because people can still look |
| `GET /health` returns 200 | The process runs. Only when this fails should the host restart the API |

The worker has no address of its own. It ends when it cannot go on, so the host only has to start it again.

## What people notice

| What happens | What people see | What is lost |
| --- | --- | --- |
| Postgres restarts | "Try again" for a few seconds. The app sends the same request again | Nothing, also when it crashes |
| A worker dies | A payment stays "processing" for up to 3 minutes, and other work of that worker for up to 15. The rest goes on as soon as another worker runs | Nothing. A card is charged once |
| An API stops while another one runs | Nothing | Nothing |
| The photo storage is slow | Every page with a picture that needs a new link takes up to 2 seconds longer. We use a link for half an hour | Nothing |
| The photo storage is away, or needs more than 2 seconds | New pictures are missing at once, and all others within half an hour. Every few seconds one page takes 2 seconds longer. No new photos | Nothing |
| Supabase Auth is away | Nobody can sign in or sign up, and admins can do nothing. Who is signed in goes on until their sign-in has to be renewed, an hour at most. After a restart of the API nobody who is signed in can go on | Nothing |
| The database is read-only | Everybody can look. Whoever saves something gets "try again", and nobody can sign in | Nothing. Sales, new cards and photos wait on the phone. Everything else people have to send again |
| Somebody holds a lock in the database | Whoever needs the same rows gets "try again" after some seconds. The rest goes on | Nothing |
| Stripe is slow or away | No new cards, bids or online offers. What was accepted is charged later | Nothing |
| More people than we can serve | Whoever looks gets "try again". Sales, offers and messages go first and take some seconds | Nothing |
| The web app is away | Phones that have the app go on. Nobody new can open it, and the website is away | Nothing |
| The API is away, the web app is not | The website is there without prices, times and cards. A link to a card opens the app, which says "Try again". Search engines get an error and come again | Whoever wants to join the waitlist has to send it again. The form keeps what they typed |
| A phone has no reception | "No connection." The app opens, and sellers go on selling. Everything else waits for a connection | Nothing. What sellers do waits on their phone |

`test/restart.test.ts` and `npm run load:quick` try the first three on each pull request.

## The database is full

**At 95% of its disk Supabase makes the database read-only.** People can look, but nobody can save anything or sign in. `/status` says `"database":"read_only"`, and the logs have the code `25006`. It ends by itself below 95%. When the disk is really full Postgres can stop: `/status` says `down`, and the logs have `53100`.

1. **See how much it is:** Supabase, Database, Settings. What takes the space, in the SQL editor:

   ```sql
   select (select pg_size_pretty(sum(pg_database_size(datname))) from pg_database) as data,
     (select pg_size_pretty(sum(size)) from pg_ls_waldir()) as log_of_changes;
   ```

   Much `log_of_changes` comes from a lot of writing in a short time, such as an import. It gets less by itself within some minutes.
2. **Get a larger disk.** This costs money and deletes nothing.
   - **Free plan:** the disk has 2 GB and never grows. Take the Pro plan (Organization, Billing), which has 8 GB.
   - **Pro plan:** the disk grows by itself, but not above 8 GB while the Spend Cap is on. Switch that off (Organization, Billing, Cost control). When it still does not grow, make it larger by hand (Database, Settings). After that it can refuse another change for four hours, so take enough.
3. **Look at `/status` until it says `ok`.** There is nothing to restart. A worker that has ended comes back by itself within a minute or two, and what waited is done then. Still `read_only` after ten minutes, although there is space? A connection from that time can keep it for half an hour. Restart the API and the worker.
4. **It says `down`, and the disk is full:** first step 2. Then restart the project (Settings, General), and wait about ten minutes.

**Do not delete rows to get space.** The disk gets nothing back from that at first, and what is in `app` are the sales, the money and the history. If something has to be corrected by hand meanwhile, begin with `begin read write;` in place of `begin;`.

**Look at the size once a month, and before a large show.** 320,000 items and 21,000 people take about 0.6 GB, without the photos: those are not in the database. The Free plan also has a limit of 500 MB as the average of a month. Above that Supabase can close the project, and that has nothing to do with the disk.

The steps at Supabase are from its page [Database size](https://supabase.com/docs/guides/platform/database-size), December 2026, and not tried. The rest is tried on our own Postgres.

## Somebody holds a lock

**Some people get "try again" each time they save something, others can go on, and `/status` says `ok`.** The log of the API has lines `request failed` with the code `55P03`. Mostly somebody has changed something by hand in the database and has not finished it: a `begin` without a `commit`. Our own requests give up after four seconds, so they are never the reason for long.

1. **Who is it?** In the SQL editor. One line for each connection that others wait for now, or that has changed something and has not finished it for 30 seconds:

   ```sql
   select pid, usename, application_name, state, now() - xact_start as since, left(query, 60) as query
   from pg_stat_activity
   where cardinality(pg_blocking_pids(pid)) = 0 and (
     pid in (select unnest(pg_blocking_pids(w.pid)) from pg_stat_activity w)
     or (backend_xid is not null and xact_start < now() - interval '30 seconds')
   )
   order by since desc;
   ```

   `idle in transaction` = it has begun something, and now it does nothing. No line, or only some that are a few seconds old: look again after half a minute. If there is still no old one, it is not a lock.
2. **Is it you, or somebody whom you can ask?** Finish it in the same window with `commit;`, or with `rollback;` when you are not sure. When it is a migration (`migrate`), wait for its end.
3. **Otherwise end it.** What it has not finished is undone, and nothing else happens:

   ```sql
   select pg_terminate_backend(<pid>);
   ```

   `t` = done. People can save again at once.

## Find the cause of an error

1. **Ask the person for the number.** When something broke on our side, the app says "Number for our support: ...". It is the id of the request. API responses have it in the `x-request-id` header, and error bodies repeat it as `requestId`, except on `/ready`. Two kinds of reply come from Fastify itself and have no id: to a request it cannot read (400, 408, 431), and a 503 while the API is stopping.
2. Search the logs for that id, or search Sentry for the tag `requestId`. For a job, use `jobId`.
3. Messages show as `[message removed]` outside development, because they can quote user data. Use the type, the code and the stack trace.

| In the log | What it is |
| --- | --- |
| `ProviderUnavailableError` | Somebody else does not answer. The first line of the `stack` says who: `auth.ts` or `storage.ts` (Supabase), or `stripe-client.ts` |
| `55P03` | [Somebody holds a lock](#somebody-holds-a-lock) |
| `25006`, `53100` | [The database is full](#the-database-is-full) |
| `28P01`, or `the database does not let the worker in` | The password in `DATABASE_URL` is wrong. The worker tries again every 90 seconds, and starts by itself once it is right in the database |
| `The API did not answer in time` in the log of the web app | Three answers in a row did not come within 0.6 seconds. The website leaves the API alone for 5 seconds each time, and shows no numbers meanwhile. Look at the API |
| `The website asks the API as often as it may` there, once a minute at most | 100 times in 5 seconds, of which robots may use 70. The API is well. Mostly a search engine opens more than 10 cards a second. It gets a 500 for some, comes again, and goes slower by itself, so there is nothing to do. When it stays for hours and people miss the text of the pages, somebody opens made-up addresses: [Someone floods us](#someone-floods-us), step 3 |
| `There is no answer of the API for a robot` there | A search engine or a chat asked for a public page, and got a 500 on purpose. It comes again. Either the API was away, or robots had used up their share: then the line above is there too. Or more than 200 pages were on their way at the same moment |
| `the sitemap is cut` in the log of the API | More cards than one sitemap may have (50,000 addresses). Which ones are missing is chance. Nothing breaks |
| Many 503 for reads, none for sales | Somebody asks for a lot and does not read the answers: [Someone floods us](#someone-floods-us), step 3 |
| `too many people join the waitlist` | [The waitlist](#the-waitlist) |
| `53300`, or `XX000` many times | The database, or the pooler in front of it, has no connection left: [Connections](#connections) |

## Someone floods us

**Wait two minutes and look at `/status`. The app defends itself:** each person and each network has limits (`packages/config/src/business.ts`), and searches take turns, so that one caller cannot take all places. Whoever asks too much gets 429, and everybody else goes on. Do not restart the API: that sets all counters back to zero.

1. **See what it is.** Each line `request completed` in the log of the API has the route, the status and, for a refusal, its `code`. Many `too_many_requests` on one route: the limits hold, and there is nothing to do. Many `unavailable`: the database cannot follow, or something else is away: [Find the cause of an error](#find-the-cause-of-an-error).
2. **Somebody with an account?** Then the lines `too_many_requests` have a `userId`. This shows who had the most in the last ten minutes:

   ```bash
   version=<the version that runs now>   # docker ps
   docker logs --since 10m api-$version | grep too_many_requests | grep -o '"userId":"[^"]*"' | sort | uniq -c | sort -rn | head
   ```

   No line: they are strangers, go to 3. Many people with a few each: honest people, go to 4. One with nearly all of them: find the handle in the SQL editor.

   ```sql
   select handle, display_name, status from app.users where id = '<userId>';
   ```

   Then an admin suspends them: "Lock someone out" in [Accounts](#accounts). It works from their next request, but the public pages still answer them, up to the limit. When there is no such row, they have only signed up. Ban them in Supabase (Authentication, Users), which works within an hour. Not tried.
3. **Strangers from many addresses:** only the host can stop them, before they reach us. Switch on its protection against attacks, or put one in front, such as Cloudflare. Then [The address of the caller](#the-address-of-the-caller) changes too. Not tried. We never write an address into the log, so look for it at the host.
4. **Honest people are refused:** they read "That was a lot in a short time", and from when on they can go on. A hall shares one address, and those who are signed in have a limit of their own. Tell them to sign in or to use mobile data. A limit that is too low is one number in `business.ts`, and a new version.
5. **Somebody uses up the mails or the text messages of the sign-in:** both have a limit for all people together and an hour. Without mails nobody can sign in for the rest of it, and without text messages nobody new can confirm a phone number, which an offer needs. Whoever is signed in goes on. Switch on [The check against bots](#the-check-against-bots).
6. **The website goes away again and again, and the API is well:** then it is about the web app. It does not count callers and writes no line about them, so ask Docker how often it had to start it again:

   ```bash
   docker inspect --format '{{.RestartCount}}' web-<version>
   ```

   A number that grows means that its memory was full, when `docker logs` ends without an error or with `heap out of memory`. It is back after a second, and phones that have the app notice nothing. 400 phones that open the app in the same second do not do that, nor 1,000 people who open the same link, 200 requests that send a lot and never end, or 1,500 readers who never read (tried with 512 MB). With 2,000 of those it was gone in some tries, and with 3,500 each time. So somebody means it, and only the host can stop them, as in 3. More memory helps meanwhile: `--memory=1g` in [Host](#host).

## Deploy

**A person does this, never on the day of a show, and begins with a backup.** The old version runs until the new one answers, so nobody notices. All commands run in the folder of the repository, on `main`. The [Settings](#settings) are in the files `production.env`, `web.env` and `backup.env` in the folder above it, where git cannot take them along.

1. **Get the new version:**

   ```bash
   git switch main && git pull --ff-only
   git rev-parse --short HEAD
   ```

   This has to be the newest commit of `main` on GitHub, with a green tick. Then read what has changed in `packages/db/migrations` since the last one:

   ```bash
   grep -l "^-- contract:" packages/db/migrations/*.sql
   ```

   A new file in this list takes something away that the version before can need. It goes out alone, at least one version after the code that stopped using it, because after it there is no way back.
2. **Build.** Keep the former version, its image and its containers: it is the way back.

   ```bash
   former=<the version that runs now>   # docker ps
   version=$(git rev-parse --short HEAD)
   docker build --build-arg RELEASE=$version --tag card-show:$version .
   docker build -f apps/web/Dockerfile --build-arg RELEASE=$version --tag card-show-web:$version .
   ```

   When `version` is the same as `former`, the new version is not here yet: step 1.
3. **Back up,** and wait for the line `backup ...`: see [Backup](#backup).
4. **Migrate.** The address is the one of the owner of the tables (`postgres`). It never goes into a file of the services. This asks for it, without showing it:

   ```bash
   read -rs MIGRATE_DATABASE_URL && export MIGRATE_DATABASE_URL
   ```

   Then:

   ```bash
   docker run --rm --env-file ../production.env -e MIGRATE_DATABASE_URL card-show:$version node packages/db/scripts/migrate.ts; echo $?
   ```

   `0` = done. Anything else: stop here, the old version runs on. See [A migration failed](#a-migration-failed).

   With `TESTING_DATABASE` it then does the same for the test world. A `0` with the line `The real tables are done. Only the test world is not` is no reason to stop: go on with step 5, and look at [Testing mode](#testing-mode) later.
5. **Start the new API** next to the old one, with the first three lines in [Host](#host) and the port that is free. Then ask it:

   ```bash
   curl http://127.0.0.1:$port/ready
   ```

   `ready` = let the proxy of the host send the traffic to this port, and stop the old one: `docker stop --timeout=10 api-$former`. `migration` = step 4 is missing. It goes away by itself after the migration.
6. **Start the new worker** with the last two lines there, and stop the old one: `docker stop --timeout=10 worker-$former`. Two at the same time do no harm: each job is done by one of them.
7. **Look:** `/status` is 200 within two minutes. Sign in, search, open a photo. No new problem in Sentry. The API and the worker report at their start what is not set up right.
8. **Start the new web app** with the last lines in [Host](#host), and only now: it can need a route that only the new API has. When `/health` answers, let the proxy send the traffic to its port, and stop the old one: `docker stop web-$former`. For a way back it is the other way around. Phones take the new version when the app is put away, or when somebody taps "Load it". What somebody has typed stays. Then look whether the website reads the API: `curl -s https://<our address>/shows | grep -c '<h1'` has to say 1.

**The very first time** there is nothing to back up, so leave out step 3. After step 4 come two steps that are never needed again: the password of the app and the bucket for the photos (steps 4 and 5 of [Set up the Supabase project](#set-up-the-supabase-project)).

## A migration failed

**Nothing has changed, and the old version runs on. Do not start the new one.** All migrations of a version are one transaction. The last line that it wrote is long. Look for one of these in it:

| In the line | What to do |
| --- | --- |
| `55P03` | A table was busy for more than five seconds. A backup or a long query does that. Run step 4 again |
| `28P01`, `3D000`, `ENOTFOUND`, `ECONNREFUSED`, or no `"code"` at all | The address in `MIGRATE_DATABASE_URL` is wrong, or nobody answers there. Read it in again, as in step 4. When it is right and the host has no IPv6, take the other address in [Connections](#connections) |
| `42501` | That was the address with `app_service`. Read in the one with `postgres`, the owner of the tables. If it was that one: the last row |
| `CERT` or `SIGNATURE` | `DATABASE_CA_CERT` in `production.env` is missing, or it is another one: [Settings](#settings) |
| `pgboss` or `pg-boss` | Our tables are done, and it stopped at the job queues. Run it again, it goes on where it was |
| `25006`, `53100`, `53300` or `XX000` | The migration is right. `25006` or `53100`: [The database is full](#the-database-is-full). `53300` or `XX000`: no connection is left, see [Connections](#connections). Then run step 4 again |
| Anything else | Look at the address once more. When it is right, the migration is wrong: correct it and give it a new number. Never edit one that has run somewhere, and never repair the tables by hand |

**`The real tables are done. Only the test world is not` is none of this.** It ended with `0`, everything is ready for the new version, and only our own team cannot test until somebody has looked at it: [Testing mode](#testing-mode).

It can also stop before it begins, and then the line is short:

- **`MIGRATE_DATABASE_URL: required`:** the variable is empty. Read it in again.
- **`MIGRATE_DATABASE_URL: Invalid URL`:** the password has a character that an address cannot hold. Write `%23` for `#`, `%2F` for `/`, `%3F` for `?` and `%25` for `%`.

## Roll back

**Start the former version again, and stop the new one: first the web app, then the API, then the worker.** The web app goes first, because it can need a route that only its own API has. `docker ps --all` shows all of them.

```bash
former=<the version that was fine>
version=<the one that is wrong>
```

**Has a setting changed since the former version ran, or was there a [Restore](#restore)? Then `docker start` is wrong.** A container keeps the settings that it was made with. After a restore it would write into the old project, and `/ready` would still say `ready`. Go to "New containers for the former version" below. Otherwise:

```bash
docker start web-$former && docker port web-$former
```

This says where it is, such as `127.0.0.1:3003`. When `curl http://127.0.0.1:3003/health` answers, let the proxy of the host send the traffic for the app there. Then the API:

```bash
docker start api-$former && docker port api-$former
```

When `/ready` says `ready` at that address, as in `curl http://127.0.0.1:3001/ready`, let the proxy send the traffic there too. Then:

```bash
docker start worker-$former
docker stop --timeout=10 web-$version api-$version worker-$version
```

Phones that have the new version take the former one like any other: when the app is put away, or with a tap on "Load it".

**New containers for the former version,** when a setting has changed or the old ones are gone. `docker images 'card-show*'` lists the images.

```bash
docker rm --force web-$former api-$former worker-$former   # "No such container" is fine
wrong=$version
version=$former
```

Now start the web app with the last lines in [Host](#host), and the API with the first three. When `/health` of the one answers and `/ready` of the other says `ready`, let the proxy send the traffic there, and start the worker. Then:

```bash
docker stop --timeout=10 web-$wrong api-$wrong worker-$wrong
```

**The tables stay as they are, also when the migration of the new version already ran.** The former version runs on newer tables, and its `/ready` is 200. Never run a migration backwards.

This does not go back:

- What people have done in the meantime. It stays, and that is right. Money that has moved stays moved.
- A migration with the line `-- contract:`. The version before it does not work any more. Do not roll back, but correct the new version and deploy again.
- Data that a wrong version has destroyed. Only a [Restore](#restore) brings it back, and it costs everything since the backup. Correct it by hand when that is possible.
- A new kind of news. Migration 0012 brings `item_for_sale`, and an API from before it stops with an error for whoever has one in their list. After a way back behind 0012 run `delete from app.notifications where kind = 'item_for_sale';`. The same with `team_joined` of migration 0021, which only admins have. It has the line `-- contract:`, but a way back works. Whoever has joined the team stays on it, and is taken off with SQL then ([Accounts](#accounts)).
- Collections of people without a shop. For a version from before migration 0017 each of them is a small shop: they see an inventory, and could publish a card. Nothing gets public by itself, and the pages of collections are not there. After the next deploy it is as before. A card that somebody has published meanwhile stays for sale without a shop. `select a.id from app.seller_accounts a where not a.is_shop and exists (select from app.items i where i.seller_id = a.id and i.visibility <> 'private');` finds them. Set `is_shop = true` there, because they wanted one.
- Offers for cards of a collection (migration 0018). It has the line `-- contract:`, but its rule is only about a new column, so a way back works. A version from before takes such an offer for one at the booth: an owner without a shop does not see theirs, a yes holds for 30 minutes, and any change of the card ends the open ones. The clock ends all the others. No money can move.
- What an item cost at first (migration 0023). It has the line `-- contract:`, but its rule is only about a new column, so a way back works. A version from before saves a heart without its first price, and that one stays empty for good. The same for a heart on an item that becomes another card meanwhile: it counts for the new one too. The numbers of `people.count` stand still until the next deploy, and nobody sees them meanwhile.
- The rule about answers of PSA (migration 0019). It has the line `-- contract:`, but no version has a grader connected, so none writes there and a way back works.

Before a version with a large migration, a person can try the former tests on the new tables. In a second clone:

```bash
git checkout <the version that runs now> && npm ci
cp -r <this folder>/packages/db/migrations/. packages/db/migrations/
npx vitest run apps/api/test/items.test.ts apps/api/test/offers.test.ts apps/api/test/sales.test.ts
```

## A sale is missing

**A phone keeps each sale, each new card and each photo until we have said yes.** So look at the phone on which the card was sold, and not at another one. What waits there is known to nobody else. **Until this page is done, nobody may delete the app from that phone, clear the data of the website or of the browser, or reset the phone:** it would be lost.

1. **Open the app there. Whoever has sold the card has to be signed in.** At the top stands how much waits, such as "2 waiting" or "1 needs you". A tap on it opens the page Waiting:

   | On the page | What it is | What to do |
   | --- | --- | --- |
   | "Needs you" | We have refused it or have a question: the card was sold already, was deleted, was on hold for somebody, or was paid for online | Read the question with them, and choose an answer. "Copy as text" gives all of it as words |
   | "Waiting" | Not sent yet | It goes out by itself while the app is open and has a connection. Leave it open for a minute |
   | "Perhaps saved already" | It was sent, and the answer got lost. So nobody can change it now | The same. It goes out once more and counts only once |
   | "Sign in again to send ..." | The sign-in has ended | The same person signs in. All of it stays |
   | "You do not work for this seller any more" | They were taken out of the team | "Copy as text", and the owner marks the card as sold. When they are on the team again, "Try again" sends it |
   | "Sent today" | It has arrived | Look under Deals, Sales |
   | "This photo did not get through. It is still on this phone." | Our storage of photos has refused it ten times | Look whether the storage works, then "Try again" |
   | "This phone cannot keep anything new. It may be full." | The phone has no room | What waits still goes out. Leave the app open, and make room on the phone. Never delete the app. When the sentence stands next to a button, that tap has changed nothing: make room first, and tap again |

2. **"Something waits on this phone. Sign in again to send it.",** and nobody is signed in: only the person who has done it can send it. They sign in on this phone. When somebody else is signed in, their account says "Something of another person waits on this phone."
3. **Nothing waits, and it is not under Deals, Sales?** Then look from our side. In the SQL editor, the last sales at a booth of one shop. `sold_at` is when somebody tapped, and `created_at` when it reached us:

   ```sql
   select s.item_id, s.price_cents, s.sold_at, s.created_at, w.handle as sold_by
   from app.sales s join app.seller_accounts a on a.id = s.seller_id
   join app.users u on u.id = a.owner_user_id left join app.users w on w.id = s.sold_by
   where u.handle = '<handle of the owner>' and s.channel = 'booth' order by s.created_at desc limit 20;
   ```

   Not there either? Then nobody has tapped "Yes, sold". They tap "Sold at booth" now. The sale has the time of that moment, and nobody can type another one. When it was at a show of the last seven days, they choose that show under "Where".
4. **Two people have sold the same card:** the first sale that reached us counts. The other person reads who it was, when and for how much, and says "It is the same sale" or "It was another card". After "It was another card" the app asks for that card as before every sale.
5. **The phone is broken, lost or was cleared:** what waited there is gone. On another phone they look which cards still look unsold, and tap "Sold at booth" there.

**In Safari on an iPhone** what waits is deleted when nobody uses the page for 7 days. On the home screen it stays. The page Waiting says so.

## This phone cannot read what waits

**The app says "This phone cannot read what waits", and "Needs you" at the top.** The browser does not open the place where it keeps things. What waits is mostly still there, so **nobody may delete the app or its data.**

1. Close the app and open it again.
2. Switch the phone off and on.
3. Still the same? Leave that phone as it is, and go on with another one: the cards that still look unsold are sold there once more. When the first phone works again and sends its sales, the app asks about each of them, and the answer is "It is the same sale".

**"This phone could not keep it."** is something else: the phone is full, and this one thing was not saved. Write it down. Then make room, with old videos for example, and never with the data of the app or the browser. Then do it again.

Not tried on a real phone.

## The scanner or a photo does not work

**The number can be typed at any time,** also without a connection: Sell, "Type it in". So nobody has to wait for this page.

| The app says | What it is | What to do |
| --- | --- | --- |
| "The camera is blocked for this app." | Somebody has said no to the camera once | Allow it in the settings of the phone or the browser, and open the page again. Until then "Use the phone's camera" works too |
| "Another app is using the camera." or "The camera has stopped." | A call, or another app | Close that app, then "Try again" |
| "The scanner did not load" | The file that reads the codes is not on the phone | It tries again by itself when there is a connection. "Try again" does it at once |
| Nothing opens, but the camera runs | The code is scratched, too bright or too small | Light on, hold the slab at an angle, 2x. After 8 seconds the page offers the other ways |
| "You have this one." or "Your shop had this number before." | The slab has been added already | Nothing. The first has "Sold" as its button, for a sale at the booth. The second has "Open it" |
| "This photo shows the number ..." | The photo shows another slab than the card. It never counts | Take the photo of the right slab |
| "This photo did not work. Take it again." | The file did not arrive or was broken | Take it again |
| "This photo is not here at the moment." | Supabase Storage does not give the picture | See "Photos" below. Everything else goes on |
| "This phone could not keep the photo." | The phone is full | Make room, and never with the data of the app |

Not tried on a real phone or with real slabs.

## Somebody cannot sign in

**Nobody has a password.** The app sends a code by email or by text message, and it has to be typed in. What people read says what is wrong:

| The app says | What it is | What to do |
| --- | --- | --- |
| "We cannot send another mail right now. Try again in a minute." | Our limit of mails for the hour is used up | When several people have it: Supabase, Authentication, Rate Limits. Is it an attack? [Someone floods us](#someone-floods-us), step 5 |
| "A code may be on its way already." | They have asked twice in a minute | Look for the mail, also in the folder for spam, and tap "I have a code". Or wait a minute |
| "We cannot send text messages right now." | The limit of the hour or of the day is used up, or the number is not from the United States | Sign in by email |
| "Too many tries. Go on in 5 minutes." | Too many tries from their network | Mobile data, or wait |
| "This code is not right, too old, or used already. Take the newest one, or ask for another." | A code by email works for an hour, and one by text message for 5 minutes. Each new one ends the one before, and each works once. When the first answer got lost on bad Wi-Fi, the right code is used up too | Take the newest one, or ask for another after a minute |
| "This phone has no room to keep your sign-in. ..." | The browser of the phone cannot store anything more. The code was not sent, so it is still good | Delete old videos or the data of other websites, and tap again |
| "We could not check that you are a person. Try again." | [The check against bots](#the-check-against-bots) is on at Supabase, and this phone has an older version of the app | Try again. The new version loads by itself. When everybody has it, `TURNSTILE_SITE_KEY` is missing or wrong |
| "The check that you are a person did not load." | Cloudflare is away, or blocked in this network | Mobile data. When everybody has it, switch the check off |
| "This number belongs to another account.", or "This email address ..." | They have a second account. We cannot join the two | Sign in with the other one |
| "This account is locked. Please write to us." | Somebody has banned them at Supabase | Authentication, Users |
| "That did not work. Try again.", or "No connection." with good reception, for everybody | Supabase Auth is away, or the mail service does not work | Does it work with a phone number? Then look at the page of the mail service. If not: [The site is down at a show](#the-site-is-down-at-a-show) |
| Nothing is wrong, but the app on the home screen of an iPhone asks for a sign-in again | It has a sign-in of its own, and knows nothing of the one in Safari | Sign in there once more |

After the sign-in an admin can also be asked for the code of their authenticator app: [Accounts](#accounts).

## The app is broken on phones

**A phone keeps the app, so a repair has to reach it.** First look whether it is the app at all: [Is it working?](#is-it-working)

- **"This page did not open.":** bring out the repair as a normal version, or the former version again ([Roll back](#roll-back)). "Load again" on that page takes it.
- **"This page did not load.":** a file of the app did not arrive, mostly because of the reception. "Load again" helps. When everybody has it, a file is missing on the web server: start the version again, or bring out the one before.
- **"This takes long. The Wi-Fi may be full." on an otherwise empty page:** a file of the app did not arrive, or the network is slow. "Load again" repairs it. When many people read it with good reception, look whether the web server sends the files under `/_next/static`.
- **The app does not even show that page:** put `SERVICE_WORKER=off` into `web.env` and start the web app anew, as in [Host](#host). Every phone then forgets the files that it has kept and loads the app from the server again. What waits on a phone to be sent stays there. An app that does not start at all is still broken the first time that somebody opens it, because the phone only hears of the change then: leave it open for a moment, close it, and open it again. Take the line out with the next version that works.
- Phones look for a new version at each start, and an open app once an hour when somebody comes back to it. Nobody has to install anything again. **Never tell people to delete the app or its data:** what waits there would be lost.
- **Which version does a phone run?** The last line of Your account says it, such as `Dealt Cards, version 41b1cc9`: the first 7 letters of the commit. In a browser on a computer there is also the element `<meta name="version">` of the page. That number changes with a setting too. The phone also has the files of the version before, in a cache `app-<version>` with `/replaced` in it. The cache without that is the one that opens next.

## Backup

**Run this each day, and each hour on the day of a show:**

```bash
docker build --tag card-show-backup backup   # once for each version
docker run --rm --env-file ../backup.env card-show-backup
```

It ends with a line such as `backup 2027-03-01T094700Z-17432: 26412032 bytes, 45 tables`. Any other end is an error, and the exit code is not 0. It does not disturb anybody. The host starts it by a schedule, for example at 09:47 UTC, before the shows open in the United States.

| In it | Not in it |
| --- | --- |
| All our tables, the history and the jobs that wait | The settings of Supabase, all keys, and what is at Stripe and Sentry |
| The sign-ins: email addresses, phone numbers and second factors | Who is signed in at the moment: after a restore everybody signs in again |
| All photos. One that somebody has deleted stays for as long as the databases that name it | Uploads that the worker had not looked at yet |
| | The [test world](#testing-mode), with its database and its photos (`testing/`). The migration makes a new one |

- **Where it is:** in `BACKUP_TO`, at another company than Supabase, because with the project its own backups go too. Supabase makes none on the free plan, and never one of the photos.
- **It is encrypted** before it leaves the machine, names too. **Without `BACKUP_PASSWORD` nobody can read it, and we cannot help.** It lies at ______ and at ______, neither of them the host or Supabase.
- **It is kept for `KEEP_DAYS`** (30), from 1 to 9999. There is no "for ever". What people have deleted stays in there for that long, and a day more.
- **Which ones are there:**

  ```bash
  docker run --rm --env-file ../backup.env card-show-backup bash -c '. ./settings.sh; rclone lsf safe:db'
  ```

  One that stopped at the photos is in this list too. Its database is whole, so a restore takes it like any other, and says how many photos have not come along.

- **How to notice that it does not run:** a cron monitor in Sentry gives an address. Put it into `BACKUP_PING_URL`, and Sentry writes when a day passes without a backup. Not tried with Sentry.
- **Every 3 months** a person tries whether it can be brought back: [Restore drill](#restore-drill). CI does the same with made-up data for each change (`npm run restore:check`).

**The first backup in a new place** also says `BACKUP_TO is for ... from now on. Before: nobody`. With `Before: a project that it did not name` there are backups already, and it cannot know whose. Look once more whether `backup.env` is that of the right project. `BACKUP_TO holds something that BACKUP_PASSWORD cannot open` means that there are backups with another password, or files of somebody else. Then nothing was saved: take the right password, or a new folder.

**Another project:** the backup stops with `BACKUP_TO is for ..., and these settings are of ...`. Nothing was saved, moved or deleted. One place only takes the backups of one project, because those of another one would push the real ones out within a month. Each project shows with the address of its storage and the time when its bucket was made. Which one is the real one?

- **The first one:** `backup.env` has the settings of another project, such as staging or a drill. Correct them. Staging needs a bucket or a folder of its own.
- **The second one,** because there was a [Restore](#restore): do step 8 there.
- **It names two before the comma:** step 8 of a restore broke off, or two projects began here at the same time. Make sure that `backup.env` is that of the real one, and do step 8.

## Restore

**Do this only when the data is gone or destroyed.** To try it, take [Restore drill](#restore-drill) and not this page. When Supabase is only away, wait: everything since the last backup is lost with a restore. **Stop the API, the worker and the schedule of the backup first,** so that nobody writes into the old project any more. Keep the old project until all is well.

Everything goes into a **new, empty** project. `restore.sh` refuses any other one, and a try with a wrong password or one that breaks off in the database changes nothing.

1. **Make a new Supabase project** with steps 1 to 3 of [Set up the Supabase project](#set-up-the-supabase-project). Stop there: no migration, and nobody signs in yet.
2. **Write the new addresses and keys** into `production.env`, `backup.env` and `web.env`. `BACKUP_TO` and `BACKUP_PASSWORD` stay. Then look whether one was forgotten:

   ```bash
   grep -c '<the 20 letters of the old project>' ../production.env ../backup.env ../web.env
   ```

   All three lines have to end with `:0`. The two keys that begin with `sb_` do not have these letters, so compare them by eye. The one for everybody (`AUTH_PUBLISHABLE_KEY`) is in two of the files.
3. **Make the bucket for the photos:**

   ```bash
   version=<the version that ran last>   # docker images card-show
   docker run --rm --env-file ../production.env card-show:$version node apps/worker/scripts/prepare-storage.ts
   ```

4. **Bring everything back.** This takes the newest backup:

   ```bash
   docker run --rm --env-file ../backup.env card-show-backup ./restore.sh
   ```

   And this another one. "Which ones are there" in [Backup](#backup) lists them:

   ```bash
   docker run --rm --env-file ../backup.env card-show-backup ./restore.sh 2027-03-01T094700Z-17432
   ```

   It fills the database, compares all numbers with those of the backup, copies the photos, and lists what does not fit together. `photos that are missing` should be 0, or a few that somebody deleted while the backup ran. **It is finished when it ends with `done`,** and not before:

   - **It broke off, or you did not see the end:** run it again. When it says `This project is not empty`, see below.
   - **`The numbers are different`:** rows are missing, and there are no photos yet. The lines above it name the tables, with `<` for the backup and `>` for this project. Take the backup before that one, and another new project.
   - **`Unable to find image`:** build it first, as in [Backup](#backup).
5. **Migrate,** as in step 4 of [Deploy](#deploy), with the owner of the new project. This is needed even when no migration is new: it gives the app its rights. With `TESTING_DATABASE` it also makes an empty test world, because that is in no backup. Whoever starts testing again gets the same two test people, with new example cards.
6. **Give the app its password.** This takes it from `DATABASE_URL` in `production.env`, and ends with `done`:

   ```bash
   docker run --rm --env-file ../production.env -e MIGRATE_DATABASE_URL card-show-backup ./app-password.sh
   ```

   Do not do it in the SQL editor. Supabase writes such a command into its log, with the password.
7. **Remove all old containers,** also the stopped ones of the version before. They still have the old addresses, and would write into the old project while everything looks well:

   ```bash
   docker ps --all --quiet --filter name=^api- --filter name=^worker- --filter name=^web- | xargs -r docker rm --force
   ```

   Start the API, wait for `/ready`, then start the worker and the web app, as in [Host](#host). `/status` is 200 within two minutes. Sign in, open a photo. Phones get the new addresses with the new web app, as with every version.
8. **Say that this project is the real one now,** with one backup by hand. A photo that is not here then counts as deleted, and after `KEEP_DAYS` it is gone from the backups too. So look once more that step 4 has ended with `done`:

   ```bash
   docker run --rm --env-file ../backup.env card-show-backup ./backup.sh new-project
   ```

   Until then each backup is refused, so that nobody takes a drill for the real one. It ends with `backup ...` as always. `new-project` works only this once. Then start the schedule again, as it was before.
9. **Tell people:** everybody signs in again. What they did after the time of the backup is gone: new accounts, items, offers, messages. Cards that they sold at the booth since then look unsold, so they mark them as sold again. What still waited on a phone is sent after the sign-in, so nobody deletes the app.

**`This project is not empty`:** look first whether `backup.env` really has the addresses of the new project. Then it depends on what it found:

- **Accounts and tables:** step 4 has filled the database before, but photos can still be missing. This brings those that are not there yet:

  ```bash
  docker run --rm --env-file ../backup.env card-show-backup ./restore.sh photos
  ```

  When it ends with `done`, go on with step 5. For another backup make another new project. **`photos that are missing: 0 of 0` means that nothing was ever restored here:** somebody did the whole set-up page. Then do the next two points, one after the other.
- **Only accounts:** somebody has signed up there. Delete them in the dashboard, under Authentication, Users. Then step 4 again.
- **Only tables:** the migration ran too early. In the SQL editor of the new project, and then step 4 again:

  ```sql
  do $$ begin
    if exists (select from auth.users) then raise exception 'People use this project. Nothing was deleted.'; end if;
    drop schema if exists app, drizzle, pgboss cascade;
  end $$;
  ```

**Paid sales get three more days** before their clock goes on, because a seller may have sent a card that the backup does not know of. Ask these sellers to type in the tracking number again. This lists them:

```sql
select u.handle, s.id, s.due_at from app.sales s join app.seller_accounts a on a.id = s.seller_id
join app.users u on u.id = a.owner_user_id where s.state = 'sold' and s.due_at is not null order by s.due_at;
```

**Once payments run,** do this before step 7. Stripe knows what has happened since the backup, and we do not:

- List the payments at Stripe since then. One whose `sale_id` is not in `app.sales` belongs to a sale that is gone. Give all of it back.
- `select sale_id from app.money_moves where kind = 'charge' and status in ('waiting', 'sending') and provider_ref is null` lists the charges that were under way. Search each `sale_id` at Stripe before the worker starts. Stripe forgets after 24 hours that it has done one already, and would charge it a second time.
- Disputes from after the backup are gone, and the seller would be paid. Ask the buyers of the sales that are on their way.

Not tried, because no payment has ever run.

## Restore drill

**Every 3 months a person tries whether the newest backup can be brought back.** People go on using the app meanwhile. Do not stop anything, and do not change `production.env`, `backup.env` or the schedule: the drill has two files of its own. It ends with step 8 on the same day, because the second project holds the data of real people.

1. **Make a second Supabase project** and call it `drill`: step 1 of [Set up the Supabase project](#set-up-the-supabase-project), and from step 2 only the signing key.
2. **Copy the two files:**

   ```bash
   cp ../production.env ../drill-production.env
   cp ../backup.env ../drill-backup.env
   ```

   Write the addresses and keys of the drill project into the copies. `BACKUP_TO`, `BACKUP_PASSWORD` and the password of `app_service` stay. Take out the key for news, so that the drill can never write to a real phone:

   ```bash
   sed -i '/^PUSH_PRIVATE_KEY=/d' ../drill-production.env
   ```

   Then look whether an address was forgotten:

   ```bash
   grep -c '<the 20 letters of production>' ../drill-production.env ../drill-backup.env
   ```

   Both lines have to end with `:0`.
3. **Make the bucket for the photos:**

   ```bash
   version=<the version that runs now>   # docker ps
   docker run --rm --env-file ../drill-production.env card-show:$version node apps/worker/scripts/prepare-storage.ts
   ```

4. **Bring the newest backup back,** and write down how long it takes. What it writes is explained in step 4 of [Restore](#restore). The commands there are for `../backup.env`: write `../drill-backup.env` instead.

   ```bash
   time docker run --rm --env-file ../drill-backup.env card-show-backup ./restore.sh
   ```

5. **Migrate, and give the app its password.** This asks for the address of `postgres` in the drill project, without showing it:

   ```bash
   read -rs MIGRATE_DATABASE_URL && export MIGRATE_DATABASE_URL
   ```

   This ends with `0`:

   ```bash
   docker run --rm --env-file ../drill-production.env -e MIGRATE_DATABASE_URL card-show:$version node packages/db/scripts/migrate.ts; echo $?
   ```

   And this with `done`:

   ```bash
   docker run --rm --env-file ../drill-production.env -e MIGRATE_DATABASE_URL card-show-backup ./app-password.sh
   ```
6. **Start only the API,** with a name and a port of its own. No worker: it would do work of production a second time.

   ```bash
   docker run --rm --detach --name drill-api --env-file ../drill-production.env --publish 127.0.0.1:3009:3000 card-show:$version
   ```

   After some seconds this says `ready`:

   ```bash
   curl http://127.0.0.1:3009/ready
   ```

   Sentry can get a report that something `is not set up right`: that is the drill project.
7. **Sign in and open a photo,** with an account that you know. The drill project sends no mail, so its secret key gives you the code. Type the email address of the account:

   ```bash
   read -r EMAIL
   ```

   ```bash
   setting() { grep "^$1=" ../drill-production.env | cut -d = -f 2-; }
   AUTH_URL=$(setting AUTH_URL)
   CODE=$(curl -sS "$AUTH_URL/admin/generate_link" -H "apikey: $(setting SUPABASE_SECRET_KEY)" -H 'Content-Type: application/json' \
     -d "{\"type\": \"magiclink\", \"email\": \"$EMAIL\"}" | grep -o '"email_otp":"[^"]*' | cut -d '"' -f 4)
   ANSWER=$(curl -sS "$AUTH_URL/verify" -H "apikey: $(setting AUTH_PUBLISHABLE_KEY)" -H 'Content-Type: application/json' \
     -d "{\"type\": \"email\", \"email\": \"$EMAIL\", \"token\": \"$CODE\"}")
   TOKEN=$(grep -o '"access_token":"[^"]*' <<< "$ANSWER" | cut -d '"' -f 4)
   [ -n "$TOKEN" ] || echo "$ANSWER"
   curl -sS http://127.0.0.1:3009/v1/me -H "Authorization: Bearer $TOKEN"; echo
   curl -sS http://127.0.0.1:3009/v1/listings | grep -oE 'https://[^"]+' | head -n 1
   ```

   The first answer has your handle. The second one is the address of a photo: open it in the browser. It is empty when no published card has a photo.

   `account_required` instead of your handle: the email address was typed wrong. Do this step again, from the first block. **Never use this with `production.env`:** it signs in as anybody. The codes were tried on the sign-in server of our own machine, and not on a hosted project.
8. **Clean up:**

   ```bash
   docker rm --force drill-api
   rm ../drill-production.env ../drill-backup.env
   unset MIGRATE_DATABASE_URL CODE ANSWER TOKEN
   ```

   Then delete the project at Supabase (Settings, General). Read its name twice before: `drill`. Write down the date, and how long step 4 took.

**The backups of production are safe from this.** `restore.sh` only reads them. When somebody runs a backup with `drill-backup.env` by mistake, it is refused: see "Another project" in [Backup](#backup).

## Settings

**A service with a wrong setting stops at once and names it, never its value.** All settings are environment variables. The rules for them are in `packages/config/src/env.ts`, and for the backup in `backup/`.

Two files with secrets, both only in the secret store of the host and in a password manager: `production.env` for the API, the worker and the migration, and `backup.env` for the backup. A third one, `web.env`, is for the web app and has no secret. In a file for Docker there are no quotes, and each value is one line.

| Setting | For | What |
| --- | --- | --- |
| `APP_ENV` | API, worker, migration | `production` or `staging`. Everything marked * is needed in both |
| `PAYMENTS` | API, worker, migration | Production has to say `off`, until a person allows real payments (Q12). In staging it is `on` when it is missing |
| `DATABASE_URL` * | API, worker, migration | `postgres://app_service:<password>@<host>:5432/postgres`, with the limited user. See [Connections](#connections) for the host |
| `DATABASE_CA_CERT` | All four | The certificate of Supabase (Database, SSL configuration), in one line with `\n` between its lines. The connection always uses TLS and checks it. Without this only certificates that every browser knows count, and Supabase's is none of them |
| `DATABASE_POOL_MAX` | API, worker | 10. The worker never takes more than 5 |
| `TESTING_DATABASE` | API, worker, migration | The name of a second database in the same Postgres, such as `testing`: small letters, digits and `_`. With it our team has a [Testing mode](#testing-mode). Empty: there is none. The name of the real database is refused. All three need the same one |
| `MIGRATE_DATABASE_URL` * | Only the migration and `app-password.sh` | The same address with the owner of the tables, `postgres`, and its password. **It never goes into `production.env`:** with it the app could change its own history |
| `SENTRY_DSN` | API, worker, migration | Where error reports go. Production needs it. Without it nobody hears of an error |
| `AUTH_URL` * | API, worker, migration | `https://<project>.supabase.co/auth/v1` |
| `AUTH_PUBLISHABLE_KEY` * | API, worker, migration | `sb_publishable_...`. Not a secret |
| `STORAGE_URL` * | API, worker, migration | `https://<project>.supabase.co/storage/v1` |
| `SUPABASE_SECRET_KEY` * | API, worker, migration | `sb_secret_...`. **It opens everything in the project** |
| `APP_URL` * | API, worker, migration | The web app, and the only page in a browser that may use the API |
| `CLIENT_ADDRESS` * | API, worker, migration | How we learn who is calling: [The address of the caller](#the-address-of-the-caller) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_SUPPRESS_NOTICES=true` | API, worker, migration | Staging with `PAYMENTS=on` needs all three, with test keys. Production refuses the first two. A live key is refused everywhere |
| `PUSH_PRIVATE_KEY` | API, worker | A secret, from `npm run push:key`. With it phones get news while the app is closed, and without it nothing of that runs. Both services need the same one. With a new one nobody gets news before they have opened the app again. **A restore drill must not have it,** or real people get messages |
| `ADMIN_SECOND_FACTOR` | API | `required` when it is missing. `off` is only possible in staging, and then an admin needs no code there |
| `TEAM_EMAIL_DOMAIN` | API | The domain of our own email addresses, such as `example.com`: one, without an @. **Whoever signs in with Microsoft, has an address there and sets up a second step is an admin** (D72). Empty: nobody gets that by their address. First do all of [The door for the team](#the-door-for-the-team) |
| `LOG_LEVEL`, `API_HOST`, `API_PORT` | API, worker | `info`, `0.0.0.0` and 3000 |
| `RELEASE` | API, worker | In the image already: the commit it was built from |
| `DATABASE_URL` * | Backup | **Another one than above:** with the owner, `postgres`, who may read the sign-ins |
| `STORAGE_S3_URL` *, `STORAGE_S3_KEY_ID` *, `STORAGE_S3_SECRET` *, `STORAGE_S3_REGION` | Backup | Supabase, Storage, S3: the address (`https://<project>.storage.supabase.co/storage/v1/s3`), a new key, and the region of the project |
| `BACKUP_TO` * | Backup | Where to, as [rclone](https://rclone.org/s3/) names it: `elsewhere:<bucket>`, with the lines below. It should speak S3, because other kinds of storage lose the type of the photos. Make the bucket by hand first, and a key that may only use this bucket. **One project for each bucket,** or a folder for each: `elsewhere:<bucket>/staging` |
| `RCLONE_CONFIG_ELSEWHERE_TYPE=s3`, `..._PROVIDER`, `..._ENDPOINT`, `..._ACCESS_KEY_ID`, `..._SECRET_ACCESS_KEY` | Backup | The account at the other company |
| `BACKUP_PASSWORD` * | Backup | Make one with `openssl rand -base64 30`, and write it down in two places first |
| `KEEP_DAYS` | Backup | 30. At least 1 |
| `BACKUP_PING_URL` | Backup | The monitor that misses a backup |

**`web.env` is for the web app, and has no secret in it.** Everybody who opens the app can read all of it. Everything marked * is needed in staging and production, and the addresses there begin with `https://` and have no slash at the end.

| Setting | What |
| --- | --- |
| `APP_ENV` *, `API_URL` *, `AUTH_URL` *, `AUTH_PUBLISHABLE_KEY` *, `STORAGE_URL` *, `SENTRY_DSN` * | As above. `API_URL` is where phones reach the API. The app should have its own project at Sentry |
| `SUPPORT_EMAIL` * | Where people write to when they need help |
| `APP_NAME` | The name under the icon, at most 30 characters. "Dealt Cards" when it is missing |
| `APP_URL` * | The address of the site, the same value as for the API. **Put it into `web.env` before the first deploy of M9,** or the web app does not start |
| `FORMER_APP_URLS` | Addresses that the site had before, such as `https://<name>.onrender.com`, with a space between them. They lead to `APP_URL`: [A new address](#a-new-address) |
| `WEBSITE` | `coming-soon` when it is missing: a waitlist, and no way into the app. `open`: everybody may come |
| `MAIL_CODES` | `on` when it is missing. `off` is for a test version without a mail service: the sign-in only takes phone numbers, and says that these are test numbers with fixed codes and that nothing is sent. The website then has "Sign in" and no "Sign up". Not possible in production |
| `SEARCH_ENGINES` | `off` when it is missing: every page asks search engines to leave it out. `on`: they are let in at once, also while the website is coming soon: [The website](#the-website) |
| `MICROSOFT_SIGN_IN` | `off` when it is missing. `on`: `/portal` has the button "Sign in with Microsoft". Only once it works at Supabase: [The door for the team](#the-door-for-the-team) |
| `TURNSTILE_SITE_KEY` | [The check against bots](#the-check-against-bots) at the sign-in (Q77) |
| `STRIPE_PUBLISHABLE_KEY` | Begins with `pk_test_`. Only in staging, for the form of a payment card |
| `SERVICE_WORKER=off` | [The app is broken on phones](#the-app-is-broken-on-phones) |

The web app does not start when it finds one of the secrets from the table above, such as `DATABASE_URL`, `SUPABASE_SECRET_KEY` or `PUSH_PRIVATE_KEY`.

An empty value counts as missing. After a change start the API and then the worker anew, as in [Host](#host), and for `web.env` the web app. A restart is not enough, because a container keeps the settings that it was made with. **Then remove the stopped containers of the version before too:** they have the old settings, and a [Roll back](#roll-back) would start them.

```bash
docker ps --all --quiet --filter status=exited --filter name=^api- --filter name=^worker- --filter name=^web- | xargs -r docker rm
```

**A change in `web.env` reaches every phone** as a new version, when it looks for one the next time. All but `APP_URL`, `WEBSITE` and `SEARCH_ENGINES`, which only the web server uses. A setting that is wrong stops the web app at its start, and it names it.

## A new address

**For the move from the address of the pilot to our own domain.** Printed codes and installed apps keep the old address, so it has to stay switched on for as long as somebody has one of them. Not on the day of a show.

1. **A day before,** ask everybody who sells to open the app with reception once and to look whether anything "waits to be sent". What still waits on a phone at the old address stays behind there. When nothing waits, they sign out. That also takes their cards and what these have cost off the phone, which nobody can do any more after the move.
2. Point the domain to the web app, also `www.<domain>`, and wait until it answers with https.
3. Set `APP_URL` to the new address, for the API, the worker and the web app. Set `FORMER_APP_URLS` of the web app to the old one. Start all three anew, the API first. Then end every sign-in that is still at the old address. Everybody signs in again anyway:

   ```sql
   update app.users set signed_out_at = now();
   ```

4. Set the new address in Supabase too (Authentication, URL Configuration). Without it nobody of our team comes back from Microsoft.
5. Look: `curl -sI https://<old address>/shows | grep -i -E '^HTTP|^location'` has to say 308 and the new address. Scan a printed code.
6. Everybody signs in once more and puts the new app on their home screen. The old one opens the new address in the browser after a start or two, and can be removed.

**Never give the old address up to somebody else.** Their page could read what is still on the phones.

## The website

- **Before it goes online:** a lawyer has looked at the waitlist and at the cards in the pictures (Q109, Q113), somebody reads the help address every day, and `APP_URL` is the address that stays.
- **The day of the opening:** try the sign-up once with a new email. In the app on a computer: "Owner dashboard", Waitlist, "Download the list". Set `WEBSITE=open` for the web app and start it anew. Write to everybody on the list once, say how the address got there and how to leave, and delete the file. The rows go by themselves.
- **`SEARCH_ENGINES=on` lets search engines in at once.** While the website is coming soon they find only its own pages, with the planned prices and the waitlist. With `WEBSITE=open` they also find cards, boxes, shows and the collections that people show, with their names. So leave it off until the address is final and the lawyer has answered (Q104, Q109, Q113). `/sitemap.xml` has everything that may be found. It is made once in ten minutes. A 503 there means that the API did not answer, and the next request tries again.
- **Take a card down before you do anything else about it.** Its page is gone after about 5 seconds. The sitemap can have the address for up to 20 minutes more. The same holds for a collection that somebody hides.
- **Another picture:** put its files into `apps/web/public/site` under the same names, change its lines in `apps/web/src/site/Picture.tsx`, read what the foot says about the pictures (`apps/web/src/site/Site.tsx`), run `npx vitest run apps/web/test/site.test.ts`, and deploy. Some visitors see the old one for up to an hour. When it shows a slab, cover the certificate number and the bar code before you do anything else, and never put the photo itself into the repository. In place of the first picture there is another one in `apps/web/other-pictures`, with a card of 1888. The pictures from before 2026-12-29, with drawn cards and cards of 1888, are in the history: `git log -- apps/web/public/site` finds them. With them the foot and the test need their old sentences too.

### New terms

A text of the lawyer needs a new version of the web app only, no migration and no new API. [How to put it in](../apps/web/legal/README.md). On its day the app tells everybody who has an account that there are new terms. The web app stops at its start with a line such as `legal/terms/2027-03-01.md: lines 14, 16: there is ...` when the text is not finished. The version before goes on.

How many have agreed, and what one person has agreed to:

```sql
select coalesce(terms_agreed, 'none') as version, count(*) from app.users group by 1 order by 1;

select created_at, after->>'termsAgreed' as version from app.audit_log
where entity_id = '<userId>' and action in ('user.created', 'user.terms_agreed') order by 1;
```

### The waitlist

- **Somebody wants to leave it:** only when the mail came from that very address, or a stranger could take others off. In the app: "Owner dashboard", Waitlist, search their email, and tap the bin in their row. The history keeps that it was done, without the email. Is it in a file that you have downloaded? Take it out there too.
- **After a restore** people are back who left after the backup was made. Look through the help mailbox since that day, and take them off again.
- **`WaitlistFull`:** so many joined that we take no more for now: 2,000 at once and then one every two seconds, or 10,000 on one day. The report comes once an hour while it goes on. Look whether they are people:

  ```sql
  select date_trunc('hour', created_at at time zone 'UTC') as hour_utc, split_part(email, '@', 2) as at,
    count(*), min(email) as one_of_them
  from app.waitlist where created_at > now() - interval '3 days'
  group by 1, 2 order by 3 desc limit 30;
  ```

  A robot: delete its rows, after a second person has looked at the hours and the domain. Real people: raise `limits.waitlist.everybody` in `packages/config/src/business.ts`, and deploy.

  ```sql
  delete from app.waitlist
  where created_at >= '<from, such as 2027-03-01 14:00+00>' and created_at < '<to>' and email like '%@<domain>';
  ```

## The check against bots

**One person can use up the mails or the text messages of an hour, and then nobody else can sign in.** With this check a phone has to show that a person is asking, mostly without a tap. It is off (Q77), and needs a free account at Cloudflare. The check is called Turnstile there.

**The order matters.** As soon as Supabase asks for the check, an app that knows nothing of it cannot sign anybody in.

1. At Cloudflare, Turnstile: add a site with the address of the app. It gives a site key and a secret key.
2. Write the site key into `TURNSTILE_SITE_KEY` in `web.env`, and start the web app anew, as in [Host](#host). The sign-in shows the check now. Supabase does not look at it yet.
3. At Supabase, Authentication, Attack Protection: switch on the protection, choose Turnstile, and put in the secret key.
4. Sign in on a phone.

A phone that still has the app from before is refused once. It keeps the address that was typed and loads the new version by itself. When that takes longer than 10 seconds, the person reads "We could not check that you are a person", and the new version still comes.

**Switch it off the other way round:** first at Supabase, then the line in `web.env`.

Tried with a stand-in for Cloudflare, and never with a real key. So try it on staging before you need it.

## The address of the caller

**Choose `CLIENT_ADDRESS` before the first start, and again after each change of the host, a proxy or a CDN.** Strangers are counted by their network. When we see the address of a proxy instead of theirs, all visitors share one limit, and one of them can lock out the rest. When we believe a header that anyone can write, there is no limit at all.

| Between us and the caller | Value |
| --- | --- |
| Nothing | `socket` |
| The proxy of the host, with a private address (10.x, 172.16.x, 192.168.x), which adds to `x-forwarded-for` | `forwarded:uniquelocal`. Add `,linklocal` or an IP range when its address is another one |
| A host that writes the address into a header of its own and removes what the caller wrote there | `header:<name>`, such as `header:fly-client-ip` for Fly.io |
| Cloudflare in front of the host | `header:cf-connecting-ip`, **only** when the host takes no request that does not come from Cloudflare |

Then try it:

1. The API reports `ClientAddressWrong` when it sees a private address. Then it counts nobody by network, so correct it soon.
2. Ask more often than a stranger may, and right after that with an address that you make up:

   ```bash
   url=https://<the API>/v1/shows
   curl -sZ --parallel-max 50 -o /dev/null -w '%{http_code}\n' "$url#[1-20000]" | sort | uniq -c
   curl -sZ --parallel-max 50 -o /dev/null -w '%{http_code}\n' -H 'x-forwarded-for: 203.0.113.7' "$url#[1-2000]" | sort | uniq -c
   ```

   The first one has to end with thousands of 429. If it has none, the answers come too slowly to reach the limit, so use `--parallel-max 200` in both. The second one has to have many 429 too. **2,000 times 200 and no 429 means that anybody can make up an address.** How many get 200 says nothing: a stranger may ask 100 times more each second.
3. While the first one runs again, open the app on a phone with mobile data a few times. If it is refused too, everybody shares one address.

Tried here with answers that take 5 to 600 ms, and not on a real host.

Our own web server calls itself `card-show-web`. When it reaches the API from a private address, that raises no alarm and it is not counted. Every other private address still does.

## Connections

**Set the pool size of Supabase to 45** (Database, Settings, Connection pooling). Its 15 are too few: then requests wait for seconds and fail.

| | Connections |
| --- | --- |
| API | 12: 10 for requests, 1 for sending jobs, 1 for `/ready` and `/status` |
| Worker | 9: 5 for its work, 3 for the queues (one of them only waits for news of new jobs), 1 for sending jobs |
| Both twice, during a deploy | 42 |
| Migration and backup | 1 and 2 |
| The [test world](#testing-mode), with `TESTING_DATABASE` | At most 7: 3 for the API and 4 for the worker. 1 while nobody tests |

Counted while more people came than one API can serve: the API took all 12, and the worker 8.

**The test world, counted on one machine:** while nobody tests, the worker keeps 1 and the API none, so it is 44 during a deploy. While one person opens pages that ask for ten things at once, it is 3 for the API and 1 for the worker, and 5 seconds later only that 1 again. **At most it could be 56 of 60 during a deploy, and then real people get "try again". So nobody tests during a deploy or on the day of a show.** They are called `api-testing` and `worker-testing`. More than 48 during a deploy while nobody tests is too many: empty the setting.

- **That fits into the sizes Nano and Micro,** which allow 60. The rest is for Supabase itself.
- **A second API** needs 12 more, 24 during a deploy. Then take the size Small at Supabase, which allows 90, and set the pool to 70.
- **Too few?** People get "try again", and the log of the API has the code `53300`, or `XX000` from the pooler. An API that gets none at all is not `ready`, and its `/status` says `down`. See who has them, as below.
- **Address:** the direct connection when the host has IPv6, else the session pooler. Both have port 5432. Never the transaction pooler on port 6543: it breaks the migration lock and the job queues, and the services refuse it.
- **With the pooler the user is `app_service.<project>`,** as for `postgres.<project>`. The API and the worker have run behind the program that Supabase uses for it (Supavisor 2.9.5 and 2.10.6), but not on a hosted project.
- **`ECIRCUITBREAKER` in the message, code `XX000`:** after a few wrong passwords this pooler lets nobody into the project for up to two minutes, also with the right one. So before you change a password, stop whatever still has the old one.
- **What the worker takes from the pooler without any work:** about 2 GB a month (815 bytes a second, 2026-12-29, without TLS). Supabase counts it as egress, and the free plan has 5 GB. When the log says `queue warning` with the type `listen_notify_unavailable`, nobody tells the worker of new jobs. Then it asks each queue every two seconds, and that is 13 GB.
- **No other pooler,** unless it clears a connection before somebody else gets it (`DISCARD ALL`). That of Supabase does. Without it pages fail with the code `42P05`.
- **Who has them.** Behind the pooler all of them are called `Supavisor`:

  ```sql
  select usename, application_name, state, count(*) from pg_stat_activity where usename is not null group by 1, 2, 3 order by 4 desc;
  ```

## Load

**These numbers are guesses, and nobody has confirmed them.** Everything below follows from them: at the first show 300 visitors and 40 sellers each do something every 15 seconds. That is 23 things a second. On a weekend with 20 shows and 6,000 visitors a quarter of them look at the same time: 100 things a second. Half as much comes on top, because each open app looks for news every half minute. Together that is about 70 requests a second at the first show, and about 310 on the weekend.

| To begin with | API | Worker | Supabase |
| --- | --- | --- | --- |
| The first show | 1, with 1 processor and 1 GB | 1, with 2 processors and 2 GB | Micro or Small |
| 20 shows on a weekend | 3 | 2 | A size with 2 processors of its own, or more |

Measured: a request takes about 3 ms of a processor in the API and 4 ms in the database, because many only ask for the number of news. So one API is at 70% with about 230 requests a second, and the weekend above keeps 1.2 processors of the database busy. The API and the worker have to run in the region of the database: a sale asks it up to 29 times, one after the other.

- **It gets tight** when many lines `request completed` have the code `unavailable`. With a `responseTimeMs` of about 5,000 all connections were taken. With `55P03` in the log [somebody holds a lock](#somebody-holds-a-lock). Look at the processors of the API and of the database.
- **The API is above 70%:** start another one. Count the [connections](#connections) first. More of them do not help when the database is the one that is full.
- **The database is above 70%:** take a larger size at Supabase.
- **The morning of a show:** one worker makes the pictures of 100 slabs in 2 to 4 minutes. When ten sellers begin at once, start a second worker. Nobody waits long for the photos of somebody else: the first ten of each seller come first.
- **`too_many_uploads`:** 200 photos of this seller are not uploaded or not ready yet. If the seller has not sent that many, their phone has asked for links and lost its connection. They delete those photos, or wait: links that nobody has used go after 3 hours.
- **Import checklists when no show is on.** An import holds the catalog for some seconds, and whoever publishes a card that they typed in may have to try again.

### Try it

```bash
npm run load               # 4 minutes. Needs Docker and 4 processors
npm run load -- weekend    # only one of its steps: pilot, weekend or overload
npm run load:quick         # 40 seconds, on the Postgres of "npm run dev"
```

It starts the real API and worker as processes, with stand-ins for Supabase Auth, Storage and Stripe, and plays people on 100,000 listings. It makes a database of its own, takes none of your settings, and refuses a server that is not on this computer. Then it says what was slow, which target was missed, and whether anything is lost, there twice or wrong.

**It adds no photos and no lists.** Most of what sellers do on the morning of a show is that. How long one worker needs for the photos stands above, and was measured without a crowd.

| | People | Processes | Targets |
| --- | --- | --- | --- |
| pilot | 23 things a second, from one address | 1 API, 1 worker | 95 of 100 answers in 300 ms, 99 of 100 searches in a second, no error, nobody refused |
| weekend | 100, from 20 addresses | 2 and 2 | The same in 500 ms |
| overload | 150, from 50 addresses | 1 and 1 | Only 503, only for whoever looks. No sale, offer or message is refused |
| quick | 20, from one address, on 10,000 listings | 2 and 2. A worker is killed, and an API stops | Everything is right, and 95 of 100 answers come in 3 seconds. It says nothing about speed |

**Ctrl-C stops it and removes what it has made.** Only after a hard kill its Postgres stays, and the next run would be slower beside it: `docker rm --force --volumes $(docker ps --quiet --filter name=card-show-load)`.

**Run it with nothing else on the computer.** The weekend needs nearly all of 4 processors, so it misses its targets when a test runs next to it. It says so when something else is busy, and then its times mean little. The hosted Supabase has never been tried under load. The last report is in [PROGRESS.md](PROGRESS.md).

## Host

**At Render** the file `render.yaml` does what stands here, and [RENDER.md](RENDER.md) says how, with what is different there.

**One image runs as the API, as the worker and as the migration. The host has to offer:** containers that run all the time, not only while somebody asks. 1 GB of memory for the API and 2 GB for the worker. At least 10 seconds between SIGTERM and the end. Restarts by themselves. The region of the database, because a sale asks it up to 29 times. And Landlock, which keeps the photos of strangers away from our keys:

```bash
docker run --rm card-show:$version setpriv --no-new-privs --landlock-access=fs --landlock-rule=path-beneath:read-file,read-dir,execute:/usr --landlock-rule=path-beneath:read-file:/etc/ld.so.cache /usr/bin/true; echo $?
```

`0` = it works there. Anything else: photos work too, but a hole in a photo decoder would open the keys of the worker. The worker reports `PhotoProcessNotLocked` at each start. Choose another host, or accept that in writing.

This is how the two services start. Other hosts call these options read-only disk, dropped capabilities, memory and how long logs are kept:

```bash
port=3001   # 3002 when docker ps shows that the version before has 3001
options="--detach --restart=unless-stopped --env-file ../production.env --read-only --cap-drop=ALL --security-opt=no-new-privileges --log-opt max-size=100m --log-opt max-file=20 --log-opt compress=true"
docker run $options --name api-$version --memory=1g --publish 127.0.0.1:$port:3000 card-show:$version
docker run $options --name worker-$version --memory=2g card-show:$version node apps/worker/src/main.ts
docker logs --tail 20 worker-$version
```

The web app has an image and a file of settings of its own:

```bash
webport=3003   # 3004 when docker ps shows that the version before has 3003
docker run --detach --restart=unless-stopped --env-file ../web.env --read-only --cap-drop=ALL --security-opt=no-new-privileges --log-opt max-size=100m --log-opt max-file=20 --log-opt compress=true --name web-$version --memory=512m --publish 127.0.0.1:$webport:3000 card-show-web:$version
curl http://127.0.0.1:$webport/health
```

- **The proxy has to pass on the `Host` header,** and `www.<domain>` and each former address have to lead to the web app too: it sends them on to `APP_URL`.
- The API and the web app end a connection after a minute in which nothing moves, and a kept one after 72 seconds without a request. A proxy has to let go of a kept one sooner than that, or now and then it uses one that we are just closing, and somebody gets a 502.
- **One address for the app and the API** is the easiest (D46): the proxy sends `/v1`, `/ready` and `/status` to the API, and everything else to the web app. With two addresses it works too, and each page asks twice as often.
- Wait for `/health` of the web app and not for its port: Next opens the port before it has looked at the settings. No cache may keep this answer. After `docker stop` it ends with 143, and that is fine.
- **The worker must reach** `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.push.apple.com` and `*.notify.windows.com` over https, for news on phones.
- **Two ports,** because the new API starts while the old one still runs. A proxy on the same machine has the certificate for https and sends everybody to one of them. The proxy is not tried, because it belongs to the host. Many hosts do all of this by themselves.
- **"The name is already in use", or a setting has changed:** a container keeps its name and its settings, also when it did not start or was stopped. Remove it and start it again as above, unless it is the one that people are using: see `docker ps`. Then the new version was never fetched ([Deploy](#deploy), step 1). Its log goes with it. Not with `docker rm --force` while it runs: that ends it at once, and whoever is waiting for an answer gets none.

  ```bash
  docker stop --timeout=10 api-$version; docker rm api-$version
  ```

  The same with `worker-` or `web-` in place of `api-`. While the web app is away for these seconds, phones that have the app notice nothing.

- **The log of a container goes back for about 5 million requests.** That is 30 hours of a full show, and weeks without one. When somebody floods us it can be only an hour, so save it first: `docker logs api-<the version that runs now> > api.log`. It takes 0.3 GB of the disk at most. Without the three `--log-opt` it grows until the disk is full. Many hosts keep the logs themselves: look how much and for how long.
- Stopped containers of the version before wait for a way back. Remove what is older than that.
- The health check of the API is `/ready`, the one for restarts `/health` ([Is it working?](#is-it-working)). The worker has none.
- The image runs without root rights, without npm, and with a disk that it cannot write to. Do not put another program in front of `node`, such as `npm start`: it would swallow the SIGTERM.
- Keep `NODE_OPTIONS=--disable-sigusr1` when you set options of your own. Without it a signal opens the debugger, and with it every key.
- `docker stop --timeout=10 api-$version` ends a service. It finishes what it is doing, and the exit code is 0. That takes up to 8 seconds, because some phone is always in the middle of a request. After 6 seconds it is cut off and has to ask again.

## Set up the Supabase project

Not done yet: there is no project, so nothing on this page was tried on a hosted one. A person does it once for staging and once for production. A [Restore](#restore) and a [Restore drill](#restore-drill) begin with the first steps of it.

1. **Make the project** in the region of the host. Switch on two-step sign-in for the accounts at Supabase and at GitHub, and add a second owner: whoever has one of them has everything.
2. **By hand in the dashboard,** because no file can do it:

   | What | Why |
   | --- | --- |
   | Signing key: ES256, as the key in use | With the old shared secret (HS256) every sign-in is refused. In a project that still has that secret, "Migrate JWT secret" only adds the new key on standby. "Rotate keys" puts it to use |
   | A mail service of our own (SMTP) | Every sign-in needs a mail. Without this Supabase sends a few an hour, refuses our limit for them, and on the free plan also our own mails with the code |
   | 1,000 mails an hour (Authentication, Rate Limits), once the mail service is on | Supabase sets it to 30 then, for all people together. Whoever comes after that cannot sign in. The file cannot change it, because the mail service is not in there. Look whether the mail service lets as many through |
   | A service for text messages, only for numbers in the United States, and with a daily limit there | Each text costs money, and anybody can ask for one |
   | A code by text message works for 5 minutes: 300 seconds (Authentication, Sign In / Providers, Phone) | Supabase has 60 seconds. In a hall a message can need longer |
   | Realtime: off | Anybody with the public key could use its channels |
   | [Audit logs](https://supabase.com/docs/guides/auth/audit-logs): written to the project database | "Find out who changed something" and [An admin account was taken over](#an-admin-account-was-taken-over) need them |
   | The size of the pool: 45 | [Connections](#connections) |

3. **All other settings are in `supabase/config.toml`:** the limits for sign-ins, codes of 8 digits by email, our mails with the code (`supabase/templates`), the second factor, no anonymous users, no Data API (decision D3), and mails about each change of an account. `<project>` are the 20 letters in the address of the dashboard. The first command only shows what differs. The second one shows it again and asks before it changes anything.

   ```bash
   export APP_URL=https://<the web app>   # or it takes the one of your own machine from .env
   npx --yes supabase@3.8.0 login
   npm run supabase:diff -- --remote=<project>
   npm run supabase:push -- --remote=<project>
   ```

   Run `npm run supabase:diff` once more afterwards. No line may say `[update]` now. `[remote-only]` is what the file leaves alone: what step 2 sets by hand, such as the limit for mails (`auth.rate_limit.email_sent`, which has to be 1000), the subjects of the mails about changes, and some settings of the database and the storage. Keep this list. Run it again each month: a line that is not in the list is a setting that somebody has changed by hand.
4. **Run the migration,** as in step 4 of [Deploy](#deploy). Then give the app its password. Make one with `openssl rand -hex 24`, and write it into `DATABASE_URL` in `production.env`. This takes it from there, and ends with `done`:

   ```bash
   docker build --tag card-show-backup backup
   docker run --rm --env-file ../production.env -e MIGRATE_DATABASE_URL card-show-backup ./app-password.sh
   ```

   Do not do it in the SQL editor. Supabase writes such a command into its log, with the password.

5. **Make the bucket for the photos,** as in step 3 of [Restore](#restore).
6. **Start the API and look at its log.** When it says that something `is not set up right`, the same line names the problem, and it is reported too. It cannot see that a key is only on standby, or that `AUTH_URL` is not the address that the tokens name. So start the web app too, as in [Host](#host), and sign in once. The mail has a code of 8 digits and no link, and Your account opens with your name. When the app says "Please sign in again" instead, the two do not fit. Do that after each change here.
7. **Try the limit for wrong passwords.** Nobody has one in the app, but Supabase still takes them. 60 at once: about 30 are answered with 400, and the others with 429.

   ```bash
   AUTH_URL=https://<project>.supabase.co/auth/v1
   KEY=<AUTH_PUBLISHABLE_KEY>
   guess() { curl -s -o /dev/null -w '%{http_code}\n' "$AUTH_URL/token?grant_type=password" -H "apikey: $KEY" \
     -H 'content-type: application/json' -d '{"email": "nobody@example.com", "password": "wrong"}'; }
   for i in $(seq 60); do guess & done | sort | uniq -c
   ```

**At a show many people have one address.** For each address our limits allow 200 requests for a code, 300 tries to type one, and 1,800 new tokens in five minutes. Wrong passwords count as tokens. Nobody counts the tries for one person, so only the length of a code stops a guess: that is why it has 8 digits by email. For admins there is the second factor on top. [The check against bots](#the-check-against-bots) would stop more.

## Testing mode

**An admin can use the whole app as a test buyer or a test seller, and no customer sees anything of it** (D73). The test world is a second database in the same Postgres, and the folder `testing/` in the bucket for the photos. Everybody on the team shares it. No code of the app can ask one of the two databases about the other.

### Switch it on, once

**Not tried on a hosted project.** What it needs is that our addresses lead to a second database too, so look at that first:

1. **Ask whether we get there,** with both users, over the same host and port as in `MIGRATE_DATABASE_URL` and `DATABASE_URL`. Only the name at the end is another one:

   ```bash
   psql 'postgres://postgres:<password>@<host>:5432/postgres' -c 'create database testing template template0'   # "already exists" is fine
   psql 'postgres://postgres:<password>@<host>:5432/testing' -Atc 'select current_database()'
   psql 'postgres://app_service:<password>@<host>:5432/testing' -Atc 'select current_database()'
   ```

   Behind the pooler the users are `postgres.<project>` and `app_service.<project>`. Both have to answer `testing`. **Any other answer: leave the setting empty.** The app would refuse to go on there by itself, because each connection of the test world asks the same before anything else.
2. **Set `TESTING_DATABASE=testing`** in `production.env`, and run the migration (step 4 of [Deploy](#deploy)). It makes the database when it is missing, and all of its tables.
3. **Start the API and then the worker anew,** as in [Host](#host). In the log of the worker there must be no line `The test world has no worker`.
4. **Look:** [Connections](#connections) while nobody tests. Then open the dashboard: "Testing mode" stands between "Business" and "People", and has two buttons. Tap "Be a seller". There are nine cards, each with a photo, and a violet bar at the top. Under "Deals" two offers wait. As a buyer "All cards" also has those of five neighbors (D80). The very first time they come one after the other, and all are there after some seconds. "Stop testing" leads back.

**Switch it off:** empty the setting, and start both anew. Whoever tests at that moment is themselves again. The database and the photos stay until somebody throws them away.

### When it does not work

Everything else goes on: the real app never needs the test world, and `/ready` and `/status` say nothing about it.

- **"Testing mode is not switched on yet."** in the dashboard: `TESTING_DATABASE` is empty for the API.
- **A tester cannot get out.** "Stop testing" is on the bar, under "Your account" and on the page that says "This page did not open." "Sign out on all my phones" on another one ends it too, and so do 12 hours.
- **`The test world has no worker`** in the log, and `TestWorldAway` at Sentry: its database is missing, closed, too old, away or another one. The API answers "try again" then, only for testing. Run the migration again and read what it says, then start the worker anew: it tries only when it starts.
- **`WrongDatabaseError`** in one of these lines: the pooler does not look at the name, and has led us to another database. Empty the setting. Nothing was asked or written there.
- **Lines of the log with `"world":"testing"`** are of its worker, and a route that begins with `/v1/testing/` is one of the test world. An error there is a fault in the app like any other. Its job is in the table `pgboss.job` of the test database.
- **`an example of the test world is missing`** in the log of the API: a neighbor, an offer or a photo could not be made. The cause stands in the same line. Everything else is there, but without a photo its shop is missing too, and so are the offers. The next start from the dashboard tries it again, and while somebody tests the API does so after two minutes.
- **After an upgrade or a pause of the project** nobody knows what happens to a second database. Ask step 1 again, and run the migration.

### Throw it away and begin anew

Nothing real is lost. Empty `TESTING_DATABASE` for the API and the worker and start both anew, so that nobody is connected. Then, as the owner:

```sql
drop database if exists testing with (force);
```

In the dashboard of Supabase delete the folder `testing` of the bucket `photos` (Storage). **Only this one:** the folder `photos` next to it has the pictures of everybody. Set `TESTING_DATABASE` again, run the migration, and start both. The next one who starts testing gets new example cards.

## The door for the team

**`https://<our domain>/portal` is where our team signs in.** Whoever has an email address of the company taps "Sign in with Microsoft", and is in the dashboard after their second step (D72). It needs a one-time setup at Microsoft and at Supabase. Not tried with a real account at either of them. Supabase describes the same in [Sign in with Azure](https://supabase.com/docs/guides/auth/social-login/auth-azure): Azure is their name for Microsoft.

### Set it up, once

A person does it who may change the directory of the company at Microsoft. **In this order:** the button comes before the last checks, because they need it, and `TEAM_EMAIL_DOMAIN` comes last. Without that nobody gets any rights.

1. **Register the app.** [entra.microsoft.com](https://entra.microsoft.com), App registrations, New registration. Any name, such as "Dealt Cards team".
   - Supported account types: **only this organization's directory (single tenant).** This is what keeps people of other companies out of our sign-in.
   - Redirect URI: "Web", and `https://<project>.supabase.co/auth/v1/callback`
2. **Write down** the "Application (client) ID" and the "Directory (tenant) ID" from its overview.
3. **Make a secret:** Certificates & secrets, New client secret. Copy the **Value**, not the ID. It shows only once, so it goes into the password manager at once, and nowhere else. **Put its end date into the calendar of two people, two weeks before.** After that day nobody comes in with Microsoft.
4. **Let Microsoft say whether an address is really ours.** Open the Manifest of the app, find `optionalClaims`, put this in its place, and save. It is from "Guarding against unverified email domains" on Supabase's page:

   ```json
   "optionalClaims": {
     "idToken": [
       { "name": "xms_edov", "source": null, "essential": false, "additionalProperties": [] },
       { "name": "email", "source": null, "essential": false, "additionalProperties": [] }
     ],
     "accessToken": [
       { "name": "xms_edov", "source": null, "essential": false, "additionalProperties": [] }
     ],
     "saml2Token": []
   },
   ```

   **Do not leave this out:** without it, whoever can give a user in our directory the address of a customer gets into the account of that customer. And nobody of us gets any rights.
5. **Only for the people that you choose** (recommended): Enterprise applications, the same app, Properties, "Assignment required": Yes. Then Users and groups: add each one. Guests in the directory cannot come in then either. After that nobody can agree for themselves to what the app may read, so do it for all of them: the same app, Permissions, "Grant admin consent". (That is how we know Microsoft. Nobody has looked it up or tried it.)
6. **At Supabase:** Authentication, Sign In / Providers, Azure. Switch it on. Client ID and secret are from steps 2 and 3. Azure Tenant URL: `https://login.microsoftonline.com/<directory id>`, with nothing after it. **Never leave the last one empty:** then the button leads to the sign-in for every company. Filled in it does not keep other companies out by itself. The choice in step 1 does.
   `supabase/config.toml` says nothing of this, so `npm run supabase:push` leaves it alone. `npm run supabase:diff` lists it as `[remote-only]`.
7. **Look at the directory:** "One directory only" [below](#look-whether-it-is-safe).
8. **Show the button:** set `MICROSOFT_SIGN_IN=on` for the web app (`web.env`), and start it anew as in [Settings](#settings). Leave `TEAM_EMAIL_DOMAIN` empty.
9. **Try it, before anybody gets rights by it.** Sign in once at `/portal` with a work account. After choosing a name it has to say "This login is not on the team." Then do the other checks below. **"Who has come so far" has to answer with one line, our directory, and `true` or `1`.** With an empty `vouched` step 4 is missing, and nobody would get in.
10. **Let the team in:** set `TEAM_EMAIL_DOMAIN` for the API (`production.env`), and start it anew. The migration of this version has to be done by then. Open `/portal` again: now it asks for the second step, and leads to the dashboard after that.

The way back needs nothing else: Supabase sends people to `/portal` of the address in "Site URL", which is `APP_URL`.

### Look whether it is safe

During the setup (steps 7 and 9), after each change at Microsoft or Supabase, and once every three months:

- **One directory only.** At Microsoft, on the overview of the app: "Supported account types" has to say "My organization only". And at Supabase, from any computer:

  ```bash
  curl -sS -o /dev/null -w '%{redirect_url}\n' "https://<project>.supabase.co/auth/v1/authorize?provider=azure&scopes=email" | cut -d'?' -f1
  ```

  It has to answer `https://login.microsoftonline.com/<our directory id>/oauth2/v2.0/authorize`. `common`, `organizations` or `consumers` in the middle: the Azure Tenant URL is missing. Switch Azure off at Supabase until it is right.
- **A private Microsoft account does not get in.** Try one in a private window at `/portal`. Microsoft itself has to refuse it.
- **Who has come so far:**

  ```sql
  select i.identity_data ->> 'iss' as directory, i.identity_data -> 'custom_claims' ->> 'xms_edov' as vouched, count(*)
  from auth.identities i where i.provider = 'azure' group by 1, 2;
  ```

  One line is right: our directory, and `true` or `1`. No line: nobody has signed in with Microsoft yet. An empty `vouched` means that step 4 is missing. It stays until they sign in again. Another directory: switch Azure off, and go on with [An admin account was taken over](#an-admin-account-was-taken-over).
- **Who is on the team:** "Your team" on the dashboard. Do you know everybody, and does everybody have their second step?

### When something is wrong

| What people read at `/portal` | What it is |
| --- | --- |
| "That did not work. Try again.", for everybody and after Microsoft | Most often **the secret has run out.** Make a new one (step 3), put it in at Supabase (step 6), try, and delete the old one at Microsoft. Nothing has to start anew. Until then the phone number is the way in, for those who have one on their account |
| "This Microsoft account is not one of ours." | Microsoft does not stand up for the address, or nobody has added this person in step 5. Look whether our domain is verified in the directory |
| "That did not work. Try again.", for one person | They have loaded the page again while it signed them in. The next try helps |
| "Microsoft gave us no email address for this account." | At Microsoft their user has no email address, most often because the mailbox is not set up yet |
| "This login is not on the team." | They came with a code and not with Microsoft, their address is not one of `TEAM_EMAIL_DOMAIN`, Microsoft does not stand up for it (`vouched` above is empty), or somebody has taken them off |
| "Type the code from your authenticator app.", and they have none | Somebody has set one up for this account before, such as whoever had the address earlier. Nobody has any rights by it. See "By hand" in [Accounts](#accounts) |
| "That took too long." | More than five minutes at Microsoft: Supabase forgets the sign-in then. They start again. It happens on the first day, when Microsoft wants a new password first |
| Microsoft says "Need admin approval" | "Grant admin consent" in step 5 is missing |
| "Second step is missing" for everybody in "Your team", and nobody new gets in | The database cannot read the tables of Supabase Auth, because they are not next to ours or have changed. `select app.has_second_step('<user id>')` in the SQL editor has to say `true` for somebody who has it. The functions are at the end of `packages/db/migrations/0021_team.sql`. Nobody loses their rights by it |
| A page of Microsoft with a number that begins with AADSTS | Microsoft says it itself, and they never came back to us. `50020`: an account of somebody else. `50105`: not added in step 5 |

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

### Try it with a test account

`npm run stripe:check` pays, refunds and more with test cards, and compares Stripe with the stand-in of our tests. It needs the test key in `.env`. Run it after an update of the package `stripe`, and before a release. It cannot run with a live key.

To become a test seller, open Your account, Payouts, in the app of that environment, and tap "Start the check". These values are from Stripe's documentation: code by SMS `000-000`, last four digits of the social security number `0000`, date of birth `1901-01-01`, address `address_full_match`, bank routing number `110000000`. Stripe can refuse the way back to a page without https. Then set `APP_URL` to any https address.

For the form of a payment card the web app needs `STRIPE_PUBLISHABLE_KEY` of the same sandbox, in `web.env`. The app was only ever tried with a stand-in for this form. With the first test account look at these:

- The form opens under Your account, Payment cards, and the console of the browser names nothing that was blocked. If it does, correct `apps/web/src/server/policy.ts`.
- With a test card whose bank wants to ask, the question opens on top of our page, and nobody is sent to another address. Stripe lists these cards under Testing.
- After a card that was refused, another one pays in the same form.
- A new card is in the list at once.
- Apple Pay, Google Pay and Link do not show.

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
| "The form for your card did not load." in the app | `js.stripe.com` is blocked in this network: try mobile data. If it happens everywhere, the console of a browser on a computer says why: Stripe is away, `STRIPE_PUBLISHABLE_KEY` is missing in `web.env`, or our policy refuses an address of theirs |

### Every day

- **Give a buyer the money back.** The way depends on where the sale is:

  | The sale | Who does it |
  | --- | --- |
  | Paid, not sent | The seller cancels it in the app |
  | Sent, or received less than 48 hours ago | The buyer reports a problem in the app. The seller or an admin ends it with a refund |
  | Later | You, in the Stripe Dashboard. The app follows by itself, and takes the share of the seller back |

  In the Dashboard give back **all of it, never a part**. The app has no refund of a part, and a person then has to sort out what the seller gets (see `partly_refunded` below). When a refund by hand fails, do nothing: the app sends its own. Only the alarm `refund_failed` needs you.
- **A bank takes money back (Stripe calls it a dispute):** answer in the Dashboard, before its date. Without an answer it is lost. An answer costs a fee that only comes back when we win, so leave small sales alone. More in "Cases at the bank" below. What comes as an alarm is in [Failed payments and alarms about money](#failed-payments-and-alarms-about-money).
- **Give a plan back:** in the Dashboard, refund the payment and cancel the subscription at once. A refund alone does not end the plan.

## Payments on and off

`PAYMENTS` decides whether anything new can be paid online. The app asks `GET /v1/settings` and hides what is not possible.

| `PAYMENTS` | Key of Stripe | What happens |
| --- | --- | --- |
| `on` | Needed | Everything works |
| `off` | Still there (only staging) | Nothing new begins: no card, bid, online offer, payout check or plan, and nothing that ships goes live. **What had begun runs to its end:** charges, refunds, payouts, disputes, plans that are cancelled |
| `off` | None (production) | The same, and the worker asks Stripe nothing. Offers at the booth, holds, booth sales, messages, want lists, search and photos work as always |

Whoever tries it all the same gets a 409 with the code `payments_off`, and nobody gets an error report for it.

**Always change `PAYMENTS` and the key for the API and the worker together.** A worker without the key charges nobody for what the API sells. Only its log (`no key for the payment provider`) and the next `MoneyAlarm` say so.

**While payments are off,** new items are only for the booth. Those from a list with a column "Ships" that says yes cannot go live until the seller switches shipping off. As a teaser or for the next show everyone can see them. The limits of the plans count: the free one has 50 published items. An admin gives a larger one in the app: Your account, "Owner dashboard", People, "See all", the person, "Give them a plan".

**Switch them off again:** set `PAYMENTS=off` and **keep the key**. Open bids and online offers end by themselves within two days. The key may only go when this gives 0 everywhere:

```sql
select
  (select count(*) from app.sales
    where payment_state not in ('none', 'cancelled', 'paid_out', 'refunded')) as sales,
  (select count(*) from app.money_moves where status in ('waiting', 'sending')) as money,
  (select count(*) from app.subscriptions where state <> 'ended') as plans,
  (select count(*) from app.chargebacks where status = 'open') as bank_cases;
```

A bank can still take money back months after a sale. Without the key we only learn of it from Stripe's emails.

**The key went too early?** Put it back, and leave `PAYMENTS=off`. The worker finds by itself what waits: money within minutes, sellers and plans within a day. Before it pays a seller it asks Stripe whether the buyer has gone to their bank meanwhile. For all other sales it only looks a week back. So when the key was away for longer, look through the disputes and refunds of that time in the Stripe Dashboard, and send their events again there. Until there is a key, the daily `MoneyAlarm` counts all the money that waits. When the key cannot come back:

| What waits | Who ends it |
| --- | --- |
| A purchase that nobody has paid (`reserved`) | The buyer or the seller cancels it in the app, and the item is free at once. Nothing else ends it. Look in the Stripe Dashboard whether the card was charged all the same, and give that back there |
| A paid card that was not sent | The seller sends or cancels it in the app. After that the money waits, see the next two lines |
| A refund | You, in the Stripe Dashboard. The sale stays as it is in the app, so note in the ticket that it is settled |
| A payout | You, with the command under "Pay a seller by hand" [below](#failed-payments-and-alarms-about-money), and **never in the Dashboard**: a transfer from there does not say which sale it is for, so the app would pay the seller again once there is a key. The amount is in `app.money_moves` (`kind` is `transfer`). First look in the Dashboard whether the buyer has gone to their bank. Here too, note in the ticket that it is settled |
| A plan | You, in the Stripe Dashboard: cancel the subscription, or Stripe goes on charging. The seller keeps the plan in the app until there is a key again |

## Failed payments and alarms about money

**A card was declined: nobody of us has to do anything, and no alarm comes.** It happens when a seller accepts an online offer or a bid, because only then the card is charged.

- The buyer reads "A purchase needs you", and has **24 hours** to pay in the app, with another card or after a question of their bank. Nobody else can buy the item meanwhile. The seller is told nothing, but sees that the payment has failed.
- When the buyer does not pay, the sale is cancelled and the item is for sale again, at once and by itself. Both are told.
- The seller can cancel earlier, and also sell the card at the booth. That does not count against them.
- Whoever has two purchases in 30 days that ended unpaid cannot bid for a while: [Bids and news](#bids-and-news).

**Somebody asks about it?** In the SQL editor. `declined`: another card can help. `confirm`: the bank wants to ask the buyer. Only their bank knows why it said no.

```sql
select id, state, payment_state, payment_problem, due_at, ended_because
from app.sales where item_id = '<item id>' order by created_at desc;
```

**The payment for a plan failed:** Stripe tries it again for some days, and the seller keeps the plan for up to 14 days. Then the app ends it. The seller can put in another card on the page of Stripe, which they open in the app.

**Everything else that goes wrong with money is an alarm.** The app settles nearly everything by itself: it looks at Stripe again and repeats what got no answer. What only a person can settle comes as an error report. Messages of errors never leave the app, so the report only has a code.

**One sale,** with the type `SaleProblem`. Each code comes once for each sale. The same word stands next to it:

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

**All together,** once a day at 14:23 UTC, with the type `MoneyAlarm`. The code counts, for example `refunds.2-disputes.1`. When the worker is down at that time, there is none that day. While there is no key of Stripe, the first two rows count everything that waits, not only what is late.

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

**Stripe has closed the account of a seller** (`payouts_need` is `support`). The "Owner dashboard" of the app lists them under "Stripe has closed their account". Find out why first, in the Stripe Dashboard. When they may sell again, take the old account away. The next time that they begin the check under Payouts, they get a new one, and nothing else has to be reset. When a transfer to them has no answer yet (`kind` is `transfer` and `status` is `sending` in `app.money_moves`), wait until a day after its `updated_at`: by then the app has found it, or Stripe has forgotten it.

```sql
with changed as (
  update app.seller_accounts set provider_account_id = null, updated_at = now()
  where id = '<seller id>' and payouts_need = 'support' returning id
)
insert into app.audit_log (action, entity, entity_id)
select 'seller.account_taken_away', 'seller_account', id from changed;
```

## Disputes

A buyer reports a card, and the seller has 3 days to answer. When the two do not agree, or nobody answers, the case waits for an admin. **It is the only thing that the app never ends by itself**, and both sides wait for their money. An alarm comes every day until it is decided: `disputes` in [`MoneyAlarm`](#failed-payments-and-alarms-about-money).

In the app: Your account, "Owner dashboard", **Problems with sales**. The oldest case is the first one. Its page has the notes and photos of both, the parcels, and any case at the bank. It is written down who opened one. Notes, photos and tracking numbers are private: never copy them into a ticket, a chat or a log.

At the end stands "What do we do?". Each button asks for a note, and both sides read exactly that.

| Button | What happens |
| --- | --- |
| Money back | The buyer gets everything back. They keep the card, unless it never came or was sent back already. Final |
| Card back first | The buyer has 7 days to send the card back, and then gets everything back. Without a parcel the seller is paid. Only once for each sale |
| Pay the seller | The seller gets what the buyer paid, less the fees. Final |

- **"It never came":** tap the tracking number, which opens the public page of the carrier. Compare the town and the day with where the buyer is, which stands above it. Delivered there speaks for the seller, no scan at all for the buyer. The seller can have mistyped the number, and can still correct it in the app: give them a day to look. The page keeps each number and says when it was corrected. A new number that only came after the dispute was opened needs a closer look.
- **"The seller does not agree", after a card came back:** they say that it is not the right one, or damaged. Decide for one of the two. A second return is not possible, and the page does not offer it.
- **"We look at this sale ourselves":** the 48 hours are over, and one of the two is locked out or we have taken the card down. "Locked" next to a name, or "We took the card down", says which it is. "Open the card" says why. The buyer has not complained, perhaps because they do not know. Decide who should have the money. Both sides only read that we look at it, so do not write more in the note.
- **"The seller has no address for a return":** ask them to add one (Your account, Address), or choose another decision.
- **"You are part of this deal":** another admin has to do it. That is why there are two: [Accounts](#accounts).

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
- `is_refundable` is true: the bank only asks. When the buyer is right, give them all the money back: [Every day](#every-day). That ends the case too.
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
- **Someone's photo has to go at once:** the seller opens the card in the inventory and taps "Delete" next to the photo. Without them, delete the folder `photos/<photo id>` in the bucket. A copy in Supabase's CDN can show for about a minute more.
- **Memory:** a worker does two photos at a time, and needs up to about 600 MB for each.

## Try real photos of slabs

**How many real slabs are cut out right, and which numbers are read wrong?** One command says it, on your own computer, without a server and without a key. Take about 50 photos for each grader, also of slabs in a stack, a sleeve and a showcase.

**The photos and the result never go into the repository.** The command refuses a folder in there.

1. Put the photos into a folder of their own. JPEG, PNG and WebP work. All of them lie directly in this one folder: the command does not look into folders inside of it, and names them at the end.
2. Say what is in them, in a file `list.csv` in the same folder. Everything but the first column can be empty, and `raw` is a card without a case. A photo without a line is tried as a slab whose grader and number nobody has said. Capitals do not matter, and semicolons work as well as commas.

   ```csv
   file,grader,number,side
   IMG_1.jpg,PSA,84512277,front
   IMG_2.jpg,CGC,,back
   IMG_3.jpg,raw,,front
   ```

3. Run it with the two folders, first the one with the photos and then the one for the result. It takes about two seconds for each photo:

   ```bash
   node apps/worker/scripts/rate-photos.ts ~/slabs ~/slabs-result
   ```

   A folder with a space in its name needs quotes around it:

   ```bash
   node apps/worker/scripts/rate-photos.ts "~/My slabs" ~/slabs-result
   ```

4. Open `sheet.html` in the folder for the result. It has each photo with its outline and the finished picture beside it, the wrong and doubtful ones first. Tick "Wrong" where a sure outline is not on the edge of the slab. The page counts the ticks, and forgets them when you close it, so write the number down.

| The table says | What it is |
| --- | --- |
| sure | The slab was cut out, and the app asks nothing. Only a person can say whether it was right. **The ones that you ticked are the worst kind**, because the seller gets a wrong picture |
| asked for the corners | The app would ask the seller. The column `doubts` in `results.csv` says why |
| not found | Nothing in the photo has the shape of a slab. The app asks here too |
| number right | The number in `list.csv` was read |
| number wrong | The app is certain that the slab has another number than `list.csv`, and would tell the seller so. Look at these first: the list is wrong, another slab was cut out, or the number was read wrong |
| another number | A number was read, but the app draws nothing from it, and a person compares. It can belong to something else: the slab next to it, a sticker of a shop, or a longer code on the label, also beside the right one. In a blurred photo it can also be a number that was read wrong. Look at the photo on the sheet to tell |
| no number read | The code cannot be read, or this side has none |

The numbers of a photo without a number in the list count nowhere, and the command says how many there are.

`results.csv` has a line for each photo:

| Column | What it says |
| --- | --- |
| `state` | `found` is sure, `unsure` is asked for the corners, `not_found` is not found |
| `doubts` | Why it asked for the corners |
| `warnings` | What the app would say to the seller about a photo that was cut out: `too_small`, `blurred`, `no_label` (no print can be seen on a label), `glare`, `grainy` |
| `blur` | How soft the print on the label is, in pixels of the straight picture, which is 1200 wide. **Higher is worse.** Empty when there is too little print to say it |
| `label_glare`, `card_glare` | How much of the label, and of the card, light has burnt out to plain white: 0 is nothing and 1 is all of it. **Higher is worse** |
| `width` | How wide the slab is in the photo, in pixels. **Lower is worse** |
| `number_read`, `number_is` | The number, and what the table counts it as: `right`, `wrong` or `another number` |
| `ms` | How long it took, in thousandths of a second |
| `problem` | Why the photo could not be read. It then only counts under "photos" |

Blur, glare and width are only there for a slab that was cut out.

| `problem` | What to do |
| --- | --- |
| `heic` | An iPhone saves its photos like this. Make a JPEG of it, see below |
| `too_many_pixels` | More than 16 million. Make it smaller, see below |
| `damaged` | The file is cut off or broken. Copy it again |
| `unsupported_type` | It is no JPEG, PNG or WebP, whatever its name says |
| `too_small`, `bad_shape`, `animated` | A side has less than 200 pixels, the photo is more than five times as long as it is wide, or it moves. Leave it out |

The first two are usual here, because the app makes each photo smaller on the phone and this command does not. On a Mac this makes smaller JPEG files of a whole folder (not tried):

```bash
mkdir ~/slabs && sips -s format jpeg -Z 2400 ~/photos/* --out ~/slabs
```

Tried with drawn slabs only. The limits of the finder stay as they are until there are numbers from real photos, and then change in an update of their own.

## Add a checklist to the catalog

Only use a list that we have the right to use. The app has no page for it. An admin sends the CSV file with a call, after the first three steps of [Call the API as an admin](#call-the-api-as-an-admin). This only looks through it:

```bash
curl -sS "https://<the API>/v1/admin/cards/import?source=<name-of-the-list>&dryRun=true" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: text/csv' --data-binary @list.csv; echo
```

When the answer is right, the same without `&dryRun=true` adds it. In the name of the list write `%20` for a space.

The answer lists `conflicts`: cards that sellers had typed in with another player. Both stay in the catalog, and whoever looked for the typed one still does. The list has the number, unless an admin had confirmed the typed card before: then the card of the list is not added.

- **The list had the wrong number:** correct its card first ([Correct the catalog](#correct-the-catalog)). Then open the typed one and tap "It is right as it is", so that it gets the number back. When the correction says "There is a card with this name already", join the card of the list to that one, answer "Yes, there is one" to the question about the old name, and then confirm. With "No, it was a mistake" the typed one does not get its number back.
- **The list had the wrong player:** correct the player, and join the typed card to the one of the list.
- Until then whoever types the name for an item or a want does not get the typed card. Only the search finds it.

Look at `joined` too: rows that became one card with several players.

The columns "Autograph" and "Rookie" take yes, no or nothing. Other names such as "Auto" and "RC" work too. The list wins: it also changes cards that are in the catalog already, from a seller or from an older list (`confirmed` and `updated`). An empty cell changes nothing. So a list can be sent again after someone has added these columns.

- Yes for an autograph means that the maker sells it as signed by hand: on the card, on a sticker or as a cut. Printed signatures ("Facsimile") are a no.
- Yes for a rookie card means that the maker marks it so, also on parallels and inserts. First Bowman cards are not rookie cards.
- Where a card has several players in rows of their own, one yes is enough. A no counts only when all of its rows say no.
- The warnings `maybe_autograph` and `maybe_rookie` name rows where only the name of the insert, variation or parallel sounds like one. Nothing is set for them. Look them up and fill in the column.

## Correct the catalog

- **Where:** in the app under Your account, "Owner dashboard", **Cards that nobody has checked**. "Not checked yet" has what sellers typed in, and "All" the whole catalog, with a search.
- **A card with a mistake:** open it, correct it and save, or tap "It is right as it is". All open offers and bids for it are closed, for good, unless only capitals or accents change. When it gets another name, the app asks "Is there also a real card with the old name?" Often there is: a seller has the gold parallel and typed the name of the base card. With "Yes, there is one", everyone who looks for the old name still does. With "No, it was a mistake", their wants go along, and nobody can bring them back. "I am not sure" counts as yes.
- **Two cards that are the same:** the page of a card shows similar ones under "Could it be one of these?", and when a correction gives a name that exists already, it offers "Join the two". The card whose page is open goes away. Items, bids and wants go over, and the open bids of the wrong one end. Its old link gives the right one, and so does its old name when someone adds an item or a want. When the two have another player, that person is asked first. The search only knows the right name. The app asks about the old name here too: with "Yes, there is one", only the items, the bids and the old link go over. The old name is free again for the card that really has it, and wants stay. When both cards have the same number and differ in the player at most, it is one card, and the answer does not matter.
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

- **A seller cannot accept a bid** (`409 accepting_paused`): in the last 30 days they have accepted two bids and then not sold, because they cancelled, did not send the card, or sold it to someone else. Accepting shows them who has bid, so this is on purpose. It ends by itself. A sale whose payment had failed does not count. When the bidder pays at the booth, the seller has to choose them under "Who bought it?", and then the first five a month do not count either. Offers still work.
- **A person cannot bid:** they have a payment that failed, or two purchases in 30 days that ended unpaid. That counts too when the seller ended the sale after the card was declined. It does not when the bank only wanted to ask the buyer, when the buyer paid at the booth, or when the money came after all.
- **The bids on a card look old:** everyone sees them as they were at the last full hour, the sellers too (D31).
- **Past prices, feed and market page** read the sales themselves. They have no job and no copy. To take an invented sale out everywhere, take its item down.
- **These jobs catch up by themselves** after the worker was down, and tell nobody twice:

  | Job | When | What |
  | --- | --- | --- |
  | `bids.tell` | every 5 minutes | Tells sellers of new bids for cards that they have, once everyone sees these |
  | `listings.changed` | after a change | Tells who looks for a card, or follows it. When it has failed for good, the next change of the price sends it again |
  | `follows.tell` | minute 41 | Tells who follows a seller of new cards |
  | `people.count` | the full hour | Counts how many want a card, each time anew, and with its first run of a day in UTC how many people watch an item (D76). When it has failed, the numbers of before stay until the next run |
  | `reports.find` | minute 17 | Looks for the same certificate twice, and for photos of other slabs |
  | `news.send` | every minute | Sends news to phones, ten at a time. When a service does not answer, once more after two seconds. When it is away, the rest waits for the next run. Without `PUSH_PRIVATE_KEY` it only ticks the news off |
  | `push.hello` | when a phone is new | Sends "This phone gets your news now", so its owner sees that it works |
  | `news.clean` | 09:19 UTC | Deletes news that is older than 90 days (Q71), and phones where nobody has opened the app for as long |

- **Switch on "What people want" and "12 people are watching" (D76):** only together with the version of the app that says that we count. Both are on since version 1.0.33 (2026-12-30), while only our own test people use the app. The notice about data has to say it before anybody else does (question 16 in `docs/LAW.md`). Set `wanted.since` and `watchers.since` in `packages/config/src/business.ts` to the day on which it goes online, in UTC, and write the same into `docs/LAW.md`, or its test fails. When the app only says one of the two, set only that one. What people add after that day counts, so both need some days to fill. The first hearts show two days later: those of the next day, at the midnight after it. A day has to say `null` again if that version is taken back. The API then says nothing any more as soon as it runs, and the next run of the job empties the tables.
- **Add a service for emails or text messages (Q41):** write an adapter for `TextNotifier` (`packages/providers`) and put it into the list in `apps/worker/src/main.ts`. Send text messages only to people who have agreed to them: a confirmed phone number is not a yes, and nothing stores one yet.

## News does not reach a phone

- **On an iPhone the app has to be on the home screen,** or Apple gives us no way to it.
- Let the person switch "News on this phone" off and on, under Your account, and wait a minute for "This phone gets your news now". When there is no switch but a text about the settings of the phone, they have said no to the question of the phone: only there they can change it. When there is neither, this browser cannot do it, or `PUSH_PRIVATE_KEY` is missing.
- **The switch goes back to off** with "That did not work": the service of the phone gave no address within 15 seconds. Try it on mobile data.
- **The reports at Sentry** have the queue `news.send` or `push.hello` and one of these codes. There is one for each code and run, so in an outage one a minute.

  | Code | What it is |
  | --- | --- |
  | `unavailable` | No clear answer, twice. These few people have it only in the app, and the others get it a minute later |
  | `http_403` | The service does not take our signature. Mostly the key has changed, and the app was not opened since |
  | `http_307` and the like | The address leads elsewhere, and we do not follow |
  | Another `http_...` | A mistake of ours |

  A phone that is gone is deleted without a report.
- **Does something wait?** `select count(*), min(send_at) from app.notifications where send_at < now();`

## Shows

- **Add a show:** in the app under Your account, "Owner dashboard", **Add a show**. The days and hours are those on the door of the hall. Everyone sees it at once.
- **Let somebody else run it:** write their short name into "Who runs it?". They can run this show and no other. The app has no list of these shows, so send them the address `https://<the app>/shows/<id>/manage`. To find it, open the show in the "Owner dashboard" in a browser on a computer, and copy it from there.
- **A show moves or is cancelled:** "Change it" and "Cancel it" on the same page. With another day all sellers are asked again, and nobody sees their booths until they say yes. A cancelled show stays cancelled.
- **A country changes its rules for the clock:** the stored moments of all future shows come from the old rules. The app only saves what somebody has changed, so this needs [a call](#call-the-api-as-an-admin) for each of them, with the same days again. The first one shows the version and the days, for the second:

  ```bash
  ask GET /shows/<id>/roster
  ask PATCH /shows/<id> '{"version": <version>, "days": [{"date": "2027-03-06", "opens": "09:00", "closes": "17:00"}]}'
  ```

- **Two sellers say that they have the same booth:** the page of the show says "Another seller has this booth too" at both. Whoever runs it confirms one.

## Search

- **An item does not show in the search, but it should:** compare it with `app.listings`. A trigger writes that table with each change of the item. To write a listing again: `delete from app.listings where item_id = '<item id>'`, then take the item down and publish it again.
- **A local database from before M3** has cards without search words, and `npm run db:migrate` refuses it. Start over as below.
- **After a change of the rules for words** (`packages/domain/src/search-words.ts`), a migration has to write the words of all cards and boxes again.

## Reports

People report items, messages, persons and ratings, and our own check adds two kinds of cases. Nothing happens by itself: an admin decides. Notes, messages and answers are private: never copy them into a ticket, a chat or a log.

An error report with the type `AdminAlarm` says once a day, at 14:17 UTC, how much waits, for example `reports.4-answers.1-oldestHours.30`. The "Owner dashboard" in the app says it at any time, with the disputes and the sellers who need us. Other codes of `AdminAlarm` come at once or within an hour, and are about admins themselves: [An admin account was taken over](#an-admin-account-was-taken-over).

In the app: Your account, "Owner dashboard", **Reports**.

1. The list has one line for each reported thing, the oldest first. "You are part of this case" means that another admin has to do it.
2. The page of a case has what each person wrote and saw, how often they were right before, and the thing as it is now. The open reports come first, 1,000 at most. It is written down who looked. An item that its seller has made private says nothing any more: what people saw stands after "They saw".
3. "Read the conversation" is only there for a message. Use it only when the message alone is not enough. It ends with the last open report. This is written down too.
4. "What do we do?" closes all the open reports that stand on the page:

| Button | What happens |
| --- | --- |
| Nothing to do | Nothing. The reports are closed |
| Take it down | The item or the rating is taken down |
| Warn them | The person only gets a notice |
| Lock the account | The person is locked out, see "Accounts" below |

All but "Nothing to do" need a reason and a note, for example "The font on the label is not the one of PSA." The page shows exactly what the person will read. When the item or the rating is down already, or the person is locked out, the button only closes the reports as right, and nobody reads the new note. To say something more, choose "Warn them". **Never write that somebody has reported them, or who.** With a message, do not name the conversation: the other side would be the only one it could be. The reporter hears nothing. Several reports of one seller are often one rival.

- **After an item is taken down** nobody finds it, and its open offers are closed. Its seller sees "Taken down by us" in the inventory. A link to a photo that someone has open still works for up to an hour (see "Photos" when a picture has to go at once). The seller keeps the item and can correct it, but not publish it, also not as another item with the same certificate. Admins see it as it was when it was taken down, and not what the seller has changed since. **A sale that runs goes on.** The seller is not paid: 48 hours after the delivery the case comes to "Disputes" with the reason `check`, and the list does not have it before that. When the buyer reports a problem it comes earlier, once the seller contests it or does not answer in time, and the buyer cannot take it back. **A sale that is completed already is paid,** also when the payout still waits: only a refund at Stripe stops that. To stop a paid sale before that, give the buyer all the money back in the Stripe Dashboard ("Every day" above).
- **Without a report:** open the card in the app, tap the three dots at the top and "Look at it as an admin", then "Take it down". The same dots are on the page of a seller. A rating has no such page: report it yourself, and another admin decides, or make [a call](#call-the-api-as-an-admin). Its id is in the list of the first one:

  ```bash
  ask GET /sellers/<handle>/ratings
  ask POST /admin/ratings/<rating id>/removal '{"reason": "abuse", "note": "..."}'
  ```

  Take a rating down for an insult or personal data, never because it is bad.
- **Answers:** each notice can be answered once, also by someone who is suspended. **Answers to our messages** in the "Owner dashboard" has what waits, with what each is about. Without "Open the report" an admin did it without a report. What came in about the person later was not the reason. "Keep it" leaves everything as it is. "Take it back" undoes it: the item or the rating is put back, or the person can come in again. An item stays private until the seller publishes it. Both need a note, which the person reads. Before anyone has answered, "Take it back" is on the page of the person, under "What we have told them".
- **"Same certificate number as another slab"** (`same_cert`)**:** two sellers show the same certificate. The case is about the one who published it later, but either can have the fake. Compare the photos of both: "Open the other card".
- **"A photo shows the certificate number of another slab"** (`photo_of_other`)**:** someone else sells that slab, so the photo is probably copied. A sticker of a shop on the slab can cause it too.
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

## Call the API as an admin

**A few things have no page in the app:** a checklist for the catalog, a rating that has to go without a report, and a show after a new rule for the clock. They need a call with the sign-in of an admin, which works for up to an hour.

1. On a computer, sign in to the app as an admin. Open Your account, "Owner dashboard", and type the code.
2. Open the console of the browser (F12 in most of them) and type this. It copies the sign-in. Chrome refuses text that is pasted there until you have typed `allow pasting`:

   ```js
   copy(JSON.parse(localStorage.getItem('session')).accessToken)
   ```

   **Whoever has it is this admin for up to an hour.** Never put it into a chat or a file.
3. In a terminal, paste it after this and press Enter. It does not show:

   ```bash
   read -rs TOKEN
   ```

4. Then this makes the calls that other pages here name, such as `ask GET /shows/<id>/roster`:

   ```bash
   API=https://<the API>
   ask() { curl -sS -X "$1" "$API/v1$2" -H "Authorization: Bearer $TOKEN" ${3:+-H 'Content-Type: application/json' -d "$3"}; echo; }
   ```

`sign_in_required`: it is too old, so begin with step 2 again. `second_factor_required`: the code is missing, see step 1. All routes are in `apps/api/openapi.json`.

## Measures of the pilot

PRD section 9 names three. Whether 7 of 10 sellers want to use it again, only they can say. For the other two the period is 90 days, and both are lower bounds.

- **10% of offers become sales.** Each negotiation counts once, with its last offer. An offer that a bid became is not one of them. A sale at the booth without an offer in the app is missing.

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

- **Under 5% of listings are wrongly shown as available.** Found out later: the seller cancelled the online sale, sold the card to someone else or did not send it, a sale at the booth reached us more than an hour later, or we took the listing down because the card was gone. A sale whose payment had failed does not count. Nobody tells us of a card that was sold elsewhere.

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

- **Somebody has lost their phone.** They tap "Sign out on all my phones" under Your account on any other phone or computer. It counts at once. When they cannot sign in, make sure that it is really them, and run all of this on the database in one go. The line with `update` has to say `UPDATE 1`, or the short name is wrong:

  ```sql
  begin;
  delete from auth.sessions where user_id = (select id from app.users where handle = '<handle>');
  update app.users set signed_out_at = now() where handle = '<handle>';
  delete from app.push_devices where user_id = (select id from app.users where handle = '<handle>');
  commit;
  ```

  The first line ends the sign-ins at Supabase, so no phone gets a new token. The second one makes our API refuse the tokens that are still out there, and the app on the lost phone then deletes the inventory with its costs at its next contact. The third one stops news on its locked screen. They can sign in again right after that.

- **On the team.** Everybody on the team is an admin. They open `https://<our domain>/portal`, tap "Sign in with Microsoft", and use their work email. The first time they choose a name and set up their second step: an app for codes, such as Google Authenticator or 1Password, best on two phones at the same moment. After that they are on the team, and the others read in the app that they are new. Nobody has to do anything else ([The door for the team](#the-door-for-the-team)). **Before the pilot there have to be two:** nobody can decide about their own case, so with only one admin a report about them or a dispute in their own deal waits for good.
- **Take somebody off the team,** the same day when somebody leaves. Both, in this order:
  1. **Close the door at Microsoft:** [entra.microsoft.com](https://entra.microsoft.com), Users, the person, "Block sign-in". Or, when only the app is meant, take them out of its list (step 5 of [Set it up, once](#set-it-up-once)). The bin alone is not enough for somebody whose account here is another one, with a phone number or a private email: they could sign in with Microsoft, get a second account, and be on the team again. We cannot see that the two are one person.
  2. **Take the rights away:** dashboard, "Your team", the bin next to their name. Do it for each account of theirs. It counts with their next request, and signing in to that account again does not bring it back. "Let them in again" below the list does. Nobody can take off themselves. Without this a phone that is signed in stays so, and a phone number on the account still works.

  Sentry gets an `AdminAlarm` (`admin_taken_off`) each time, so say to the others that it was you.
- **Never give the address of somebody who has left to somebody else.** The new person would get into the old account, with its cards and its messages, and the old one could still get in too, with a phone number. When it has to be: first give the old account another address, as in "Somebody wants another email address" below. The new person then gets an account of their own.
- **By hand, for an emergency:** nobody can come in with Microsoft, or the account has an authenticator app that is not theirs. Do all of it in one go, while you talk to them. The rights only count with the second step, but until that is set up, whoever is in the account too could set it up first.

  1. They sign up in the app like everyone else, and install an app for codes.
  2. They tap "Sign out on all my phones" under Your account and sign in again. Now nobody else is in the account. Is there an authenticator app already that is not theirs? Delete it: `delete from auth.mfa_factors where user_id = '<user id>'`.
  3. A person runs this on the database:

     ```sql
     with changed as (
       update app.users set is_admin = true where handle = '<handle>' and not is_admin returning id
     )
     insert into app.audit_log (action, entity, entity_id, after)
     select 'user.admin_granted', 'user', id, '{"isAdmin": true, "how": "by_hand"}' from changed;
     ```

  4. They open `/portal`, or close the app and open it again. Under Your account, "For admins", is **Second step**. They tap "Set it up", scan the code with the app for codes, and type the six digits that it shows. Best they scan it with a second phone at the same moment, or tap "Add a second phone" afterwards.
  5. Look whether it was them. There has to be one line with `verified`, or two with a second phone that was added afterwards, and all of them from the last minutes:

     ```sql
     select f.status, f.created_at from auth.mfa_factors f join app.users u on u.id = f.user_id
     where u.handle = '<handle>';
     ```

     Something else is there, or nothing? Take the rights away again and delete these lines, both as below, and begin anew.

- **"Type the code from your authenticator app":** the app asks an admin for it after each sign-in and every 12 hours. Without the code they have no more rights than everyone else (`second_factor_required`).
- **An admin has lost their phone:** make sure that it is really them. With a second phone for codes they can go on, but the lost one still gives codes. So take all of them away in any case, `delete from auth.mfa_factors where user_id = '<user id>'`, and then do steps 2, 4 and 5 of "By hand" at once. If they cannot do it now, take their admin rights away until then:

  ```sql
  with changed as (
    update app.users set is_admin = false where id = '<user id>' and is_admin returning id
  )
  insert into app.audit_log (action, entity, entity_id, before, after)
  select 'user.admin_revoked', 'user', id, '{"isAdmin": true}', '{"isAdmin": false}' from changed;
  ```

  They are off the team then, also with Microsoft: the database keeps the day by itself. "Let them in again" on the dashboard ends that, after they have their second step.

- **Lock someone out:** an admin opens Your account, "Owner dashboard", People, "See all" below "Everybody with an account", finds them by name, short name, email or phone number (whoever has just the short name that you type stands at the top), and taps "Lock the account" on their page. The person reads the reason and the note, and can answer once ("Reports" above). It works from their next request, and for the staff of their seller account too. Their open bids end, and do not come back when they are let in again. **Their sales go on,** and the page lists them with their dates under "What they buy and sell now": a card that is paid and not sent is refunded after 5 days, and one that was sent waits for an admin after the delivery. "Open the account again" lets them in and takes the notice back. A ban in the Supabase dashboard alone does not stop a token that is still valid, for up to an hour.
- **The same page** has "Give them a plan", and "Trust this seller" for somebody who has passed the check of Stripe.
- **Somebody wants another email address.** The app sends them to us, because nobody can change it there. Make sure that it is really them: they write from the old address, or you call the phone number of the account. Then a person changes it with the secret key. `<user id>` is `app.users.id`:

  ```bash
  read -rs SECRET   # SUPABASE_SECRET_KEY, it does not show
  curl -sS -X PUT "https://<project>.supabase.co/auth/v1/admin/users/<user id>" -H "apikey: $SECRET" \
    -H 'Content-Type: application/json' -d '{"email": "<the new one>", "email_confirm": true}'; echo; unset SECRET
  ```

  They sign in with a code to the new address, and the app knows it from then on. Tried on the sign-in server of our own machine, and not on a hosted project.
- **Somebody wants to delete their account.** The app sends them to us too. What we may delete and have to keep is a question for the lawyer (Q88), and there are no steps for it yet. Write back that it has arrived, and keep the mail.
- **Find out who changed something:** the table `app.audit_log` has changes of status, level, trust, admins, sellers and staff, what admins did, and who has read a report, a conversation or a dispute. Sign-ins and changes of an email address, phone number or password are in Supabase's own log, `auth.audit_log_entries`.

  ```sql
  select l.created_at, actor.handle as who, l.action, l.entity, l.entity_id, l.before, l.after
  from app.audit_log l left join app.users actor on actor.id = l.actor_id
  where l.entity_id = '<id of the person, item, offer, sale, card or report>' order by l.created_at;
  ```

- **Nobody can sign in, and admins get "try again":** Supabase Auth is away. See the table in [The site is down at a show](#the-site-is-down-at-a-show).

## Changes that the owner asks for

The owner writes on the dashboard what should be different, and where. **Read the list each time before you work on the app.** `phone` is a window below 900 pixels, `computer` one from there on, and `both` is the usual case.

```sql
select c.id, c.created_at::date as asked, c.state, c.place, c.text, c.answer
from app.change_requests c where c.state in ('new', 'doing') order by c.created_at;
```

It is in the words of the owner. When something is not clear, ask them, and do not guess. Say on the list how far it is, because nobody else tells them:

1. When you begin. From now on the owner cannot change the text any more:

   ```sql
   with changed as (
     update app.change_requests set state = 'doing', updated_at = now()
     where id = '<id>' and state = 'new' returning id
   )
   insert into app.audit_log (action, entity, entity_id, before, after)
   select 'change.updated', 'change', id, '{"state": "new"}', '{"state": "doing"}' from changed;
   ```

2. When the version with it is online, and not before. The answer is for the owner, in a sentence or two:

   ```sql
   with changed as (
     update app.change_requests set state = 'live', version = '<1.2.0>', answer = '<what is different now>',
       updated_at = now()
     where id = '<id>' and state = 'doing' returning id, version
   )
   insert into app.audit_log (action, entity, entity_id, before, after)
   select 'change.updated', 'change', id, '{"state": "doing"}',
     jsonb_build_object('state', 'live', 'version', version) from changed;
   ```

Each has to say `INSERT 0 1`. For something that we do not do now, `state = 'later'` with an answer that says why. An admin can do the same over the API: `PATCH /admin/changes/<id>` ([Call the API as an admin](#call-the-api-as-an-admin)). Never copy the texts into a log or into `audit_log`.

## Change the app

**What people have on their phones is older than what you write.** So the queue of an old app and the one of a new app have to read the same things.

- **The database `waiting` in the browser holds what nobody else knows.** Never raise its version, never delete it, never rename a field in it, and only add fields that can be missing (`apps/web/src/offline/store.ts` and `entries.ts`; `verdicts.ts` says what goes out next and what an answer means). Otherwise sales are lost, on the way back to a former version too.
- **The app starts with what the API has said last:** the person, the settings and the inventory. A new version is often opened for the first time without reception, so it has to live with the answers that the version before has kept. Let it do without a new field, as it does without `termsAgreed`. When that is impossible, raise `KEPT_SINCE` in `apps/web/src/kept.ts`, or `SHAPE` in `apps/web/src/offline/copy.ts` for the inventory alone. **Then every phone has to be online once before somebody can sell with it,** so do it days before the next show, and tell the sellers.
- **Before a change of `apps/web/src/offline` or of the page of a card (`apps/web/src/screens/capture/ItemForm.tsx`) goes out,** let the random tests run for longer than CI does. They need the containers of `npm run dev`:

  ```bash
  npm run app:build
  RANDOM_TIMES=3 npx playwright test waiting-random.spec.ts
  RANDOM_TIMES=3 npx playwright test typed-random.spec.ts
  ```

  Two people share a phone, answers get lost, the phone is switched off 15 times, and in the end each card, photo and sale has to be there once. In the second one sellers change a card in any order while answers are late or lost, and it has to end as they wanted it. Each takes a few minutes, and a failure names its seed. `RANDOM_SEED=<number>` in front of it throws the same dice again, though the order can differ a little.
- **After a change of the API** run `npm run openapi` and `npm run client`. A new code for a refusal needs a sentence in `apps/web/src/text/refusals.json`, one for a field, a list or a photo in `apps/web/src/text/problems.json`, and a new state one in `apps/web/src/text/states.ts`. Tests name what is missing.
- **The sentences of the sign-in have numbers in them,** such as "Go on in 5 minutes". They belong to the limits in `supabase/config.toml`, and to those that a person has set at Supabase. Whoever changes one changes the other: `apps/web/src/auth/texts.ts`, and the mails in `supabase/templates`, which say how long a code works.
- **A new page** needs a line in `apps/web/src/screens.ts`. Printed codes and installed apps keep the old addresses, so never take one away.
- **How much a phone loads:** `npm run app:build`, then `npm run app:size`. It fails above the budget.

## Change the API

**From version 1.0.0 on the API only grows.** People have an app on their phones that was built with an older version of it. `apps/api/contract.json` is the frozen copy that such an app relies on, and CI (`npm run openapi:check`) compares each change with it.

- **Always possible:** new routes, new fields in an answer, new input that can be left out, wider limits, input that can also be null, new codes for a refusal.
- **A break:** something is gone or renamed, input that was not needed before, a narrower limit, a new value in a fixed list of an answer, another default, a route for fewer people, a code of a refusal that is not in the text any more.

When the check names a break, do not change the old way. Add a new one next to it, as a new field or a new route.

What was added after the last freeze can still change. So freeze again when an app that uses it goes out:

1. Raise the version in `apps/api/src/app.ts`: 1.1.0 after 1.0.0. That changes nothing on the phones. `KEPT_SINCE` is a number of its own ([Change the app](#change-the-app)).
2. Freeze it. This refuses a break:

   ```bash
   npm run openapi:freeze
   ```

3. Commit `openapi.json` and `contract.json`.

**A break needs a person** who knows that no installed app needs the old way. Raise the first number of the version, 2.0.0 after 1.4.0, and then:

```bash
npm run openapi:freeze -- --accept-breaks
```

**Never change `contract.json` by hand.** CI compares it with the one on `main`. When the two differ, the version has to be higher, and for a break its first number. It is never higher than the one in `app.ts`.

## An admin account was taken over

**Take the rights away first, and ask later.** The report `AdminAlarm` has one of these codes. It never says who it was.

| Code | What happened |
| --- | --- |
| `admin_suspended` | An admin has suspended another admin |
| `admin_taken_off` | An admin has taken another one off the team |
| `suspensions.<number>` | One admin has suspended more than 5 people in an hour |
| `adminActions.<number>` | One admin did more than 60 things in an hour. Looking does not count |

All commands are for the SQL editor of Supabase. They also work when no admin is left.

1. **Who was it, and what did they do?**

   ```sql
   select l.created_at, l.actor_id, actor.handle as admin, l.action, l.entity_id, person.handle as about, l.after
   from app.audit_log l
   join app.users actor on actor.id = l.actor_id
   left join app.users person on person.id = l.entity_id
   where l.created_at > now() - interval '1 day' and (actor.is_admin or actor.id in (
       select entity_id from app.audit_log where action = 'user.admin_revoked'))
     and (l.entity in ('user', 'notice', 'report', 'rating', 'card', 'dispute', 'show', 'thread')
       or l.action in ('item.removed', 'item.put_back', 'seller.plan_granted'))
   order by l.created_at desc;
   ```

   **Call that admin, by voice.** A message in the app or a mail can come from the thief. If it was them and they had a reason, stop here.
2. **Lock the account out.** This works with its next request, and ends every sign-in. The second factor goes too, because it can be that of the thief.

   ```sql
   begin;
   with changed as (
     update app.users set is_admin = false, status = 'suspended', updated_at = now() where id = '<admin id>' returning id
   )
   insert into app.audit_log (action, entity, entity_id, after)
   select 'user.admin_revoked', 'user', id, '{"isAdmin": false, "status": "suspended"}' from changed;
   delete from auth.sessions where user_id = '<admin id>';
   delete from auth.mfa_factors where user_id = '<admin id>';
   commit;
   ```

   They do not get the rights back with Microsoft either. When the account at Microsoft was taken too, close it there first (Users, "Block sign-in").

3. **Let the other admin in again,** when the thief has suspended them. Were they taken off the team? Then also step 3 of "By hand" in [Accounts](#accounts):

   ```sql
   with changed as (
     update app.users set status = 'active', updated_at = now()
     where id = '<other admin id>' and status = 'suspended' returning id
   ), taken_back as (
     update app.notices n set status = 'withdrawn', decided_by = n.user_id, decided_at = now(), updated_at = now()
     from changed
     where n.user_id = changed.id and n.kind = 'suspended' and n.status <> 'withdrawn'
   )
   insert into app.audit_log (action, entity, entity_id, before, after)
   select 'user.status_changed', 'user', id, '{"status": "suspended"}', '{"status": "active"}' from changed;
   ```

4. **Undo the rest,** with that admin and the list from step 1:

   | In the list | What to do |
   | --- | --- |
   | `user.status_changed` | In the app, on the page of the person: "Open the account again". Their open bids do not come back |
   | `item.removed` | On the page `/admin/items/<id>`: "Put it back". The seller publishes it again |
   | `rating.removed`, `notice.sent` | On the page of the person: "Take it back". The column `after` of `notice.sent` has their `userId`, and `select handle from app.users where id = '<userId>'` gives the short name for the search in the list of people |
   | `dispute.changed` | [Disputes](#disputes). Money that was given back does not return. A sale that waits for its payout can still be stopped |
   | `card.corrected`, `card.joined` | [Correct the catalog](#correct-the-catalog) |
   | `user.admin_granted`, `user.admin_revoked` | On the dashboard, "Your team": take off whom you do not know, and let in again whom the thief has taken off |
   | `seller.plan_granted`, `user.trust_changed` | On the page of the person: "Give them a plan", "Trust this seller" |
   | `report.read`, `thread.read`, `dispute.read` | They have read private messages and notes. Ask the lawyer whether these people have to be told |
   | Nothing | They could look at the email and phone number of everybody with an account and on the waitlist, and that is not written down (D70). So take it that they did, and ask the lawyer the same. `waitlist.taken` in the list: they have the waitlist in a file |

5. **Give the account back** once you know how it was lost. Compare the email address and the phone number in Authentication, Users with those that you know, and correct them: a thief who had the session can have added a number of their own. The command under "Somebody wants another email address" in [Accounts](#accounts) changes the address. Whoever reads their mails can sign in as them, so they change the password of their mailbox first. Lift the suspension with step 3, and then begin with step 2 of "By hand" in [Accounts](#accounts).

**The history cannot be erased with the keys of the app.** Whoever has the account at Supabase or the password of `postgres` can do it. Then go on with [A key got out](#a-key-got-out).

**The account of somebody who is no admin:** an admin suspends them, a person deletes their rows in `auth.sessions` as above, and the rest is step 5.

## A key got out

**Make a new one, start the API and the worker with it, and only then delete the old one.** Otherwise the app stands still in between. A key that was in a commit, a chat or a log counts as stolen, also when it was there for a minute. Deleting the commit does not help: the repository is public, and others read along. Do not tell the job `secrets` to ignore it before it is dead.

| Key | What it opens | A new one |
| --- | --- | --- |
| `SUPABASE_SECRET_KEY` | All files and all accounts | Supabase, Settings, API Keys: add one, and delete the old one at the end |
| `DATABASE_URL` of the app | All our tables. It cannot change the history, and not read the passwords | "A new password for the app" below. Then start both services at once: until then the app stands still |
| `MIGRATE_DATABASE_URL`, `DATABASE_URL` of the backup | Everything in the database | Supabase, Database, Settings: reset the password of `postgres`. It goes into `backup.env`. Then end the open connections and look for other logins, as below |
| `STORAGE_S3_KEY_ID` and `STORAGE_S3_SECRET` | All files | Supabase, Storage, S3: a new key, and delete the old one |
| The key of the place for the backups | It can delete them. Without `BACKUP_PASSWORD` it cannot read them | At that company |
| `BACKUP_PASSWORD` | Every backup that somebody has a copy of | Make a new one, run a backup with it into a new folder, look that it can be restored, and delete the old ones |
| `PUSH_PRIVATE_KEY` | Whoever also has the addresses in our database can write to these phones | `npm run push:key`, and start the API and the worker with it. Each phone gets news again once the app was open on it |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Payments, or events that look like those of Stripe | Stripe, Developers: roll the key, or the secret of the endpoint |
| The accounts at Supabase, GitHub and the host, and their tokens (`sbp_...`) | Everything | Change the password, end all sessions, delete the tokens. Look who else is an owner |
| The key that signs the sign-ins. Only Supabase has it | Anybody can be anybody | Authentication, Signing keys: make a new one, "Rotate keys", and "Revoke" the old one. Everybody signs in again. **Then wait 10 minutes and start the API anew,** not earlier: Supabase itself hands out its old list of keys for that long, and the API keeps what it gets for ten more. Until then somebody with the old key still gets in, but not as an admin. If that is happening right now, stop the API for these minutes |
| `AUTH_PUBLISHABLE_KEY`, `SENTRY_DSN`, and everything in `web.env` | Nothing. They are public | |

**A new password for the app.** Make one with `openssl rand -hex 24` and write it into `DATABASE_URL` in `production.env`. This asks for the address of `postgres`, without showing it:

```bash
read -rs MIGRATE_DATABASE_URL && export MIGRATE_DATABASE_URL
```

And this ends with `done`:

```bash
docker run --rm --env-file ../production.env -e MIGRATE_DATABASE_URL card-show-backup ./app-password.sh
```

Do not do it in the SQL editor. Supabase writes such a command into its log, with the password. The command also ends all connections of the app. Postgres only asks for a password when a connection begins, so a thief who is connected would stay. Now remove the two that run with the old password, and start both again as in [Host](#host):

```bash
version=<the version that runs>   # docker ps
docker rm --force api-$version worker-$version
```

**After a new password for `postgres`** run this in the SQL editor, for the same reason. The new one has to be saved before, or their program is back at once with the old one:

```sql
select pg_terminate_backend(pid) from pg_stat_activity where usename = 'postgres' and pid <> pg_backend_pid();
```

Whoever had that one can also have made a login of their own, and it still works. This shows the newest first:

```sql
select rolname from pg_roles where rolcanlogin order by oid desc;
```

Those of Supabase are `authenticator`, `pgbouncer`, `postgres`, `supabase_admin`, `supabase_auth_admin`, `supabase_etl_admin`, `supabase_read_only_user`, `supabase_replication_admin` and `supabase_storage_admin`. Ours is `app_service`. Lock out any other one with `alter role <name> nologin`, and then end its connections in the same way.

**The stopped containers of the version before still have the old key.** Once the new ones run, remove them, or a [Roll back](#roll-back) starts them:

```bash
docker ps --all --quiet --filter status=exited --filter name=^api- --filter name=^worker- | xargs -r docker rm
```

Then:

1. **What was done with it?** The logs of Supabase (Logs, API and Postgres) show requests from addresses that are not the host. "An admin account was taken over" has the query for our own history.
2. **Personal data can be out,** when it opened the database, the files or a backup. Write down when it began and ended, and call the lawyer the same day: most states have a time limit for telling people.
3. **How did it get out?** Correct that before the new key goes the same way.

Not tried on a hosted project.

## Updates

**Merge what Dependabot opens once CI is green.** It looks for new packages each Monday and for new actions and images each month, and waits a week before it takes one, because most hijacked versions are found by then. It only works from `main`.

- **A security update comes at once.** Take it the same day when it is for `sharp` (it opens the photos of strangers), `fastify`, `pg`, `zod` or `stripe`, and then [Deploy](#deploy).
- **A new major version** (the first number) is a pull request of its own. Read what has changed first.
- **The job `packages` is red, and nobody has changed anything:** somebody has found a hole in a package that we use. `npm audit` names it. When there is no update yet, look whether we use that part at all. Then either set a version by hand under `overrides` in `package.json`, or write down in `docs/DECISIONS.md` why it does not touch us and wait. Never run `npm audit fix --force`: it also takes major versions.
  - Set by hand now: `glob` 15.0.17 (GHSA-ph72-6qx5-m2gq and GHSA-w4g8-mp59-hhc3, 2027-01-01). `@fastify/static` and `@sentry/node` still ask for version 14. It is about patterns for files to leave out, and we give none from outside. Take it away again when both ask for 15: first the line in `package.json`, then `npm update glob`.
- **The job `secrets` is red:** it names the file, the line and the commit. [A key got out](#a-key-got-out). When it is no secret, add a narrow exception to `.gitleaks.toml`.
- **Node** stands in six places: `.node-version`, `engines` in `package.json`, and both `FROM` lines of `Dockerfile` and of `apps/web/Dockerfile`. Dependabot only sees the last four. Change all of them together.
- **The package `stripe` brings a new version of their API** (`apiVersion` in `packages/providers/src/stripe-client.ts`, now `2026-12-16.endive`). The form for a payment card has to speak the same one: put the last word into the address in `apps/web/src/payments/stripe.ts` in the same change. Then `npm run stripe:check`, and open the form once.
- **Postgres at Supabase** gets a new first number, such as 18 after 17, when somebody presses "Upgrade project" there, or with a new project. The backup needs at least the same one. Else it stops with `aborting because of server version mismatch`, and nothing is saved. Then put the new version and its digest into the line `FROM postgres:` of `backup/Dockerfile` (`docker pull postgres:18` shows the digest), build the image as in [Backup](#backup), and run it. This can be done before the upgrade: 18 also saves and restores a 17.
- **Nobody watches these,** so look twice a year: gitleaks in `.github/workflows/security.yml` (the checksum is in the file `gitleaks_<version>_checksums.txt` of its release) and the command line of Supabase in `package.json`.
- **GitHub stops the daily check after 60 days without a change in the repository.** Switch it on again under Actions.

## Change the database

1. Edit `packages/db/src/schema`. Export every table from `index.ts`.
2. Run `npm run db:generate -- --name <what_changes>` and read the SQL. When you rename a column it asks a question, so it needs a person at a terminal.
3. Commit the migration with the schema change. CI fails when one is missing.
4. If another branch added a migration first, merge that branch. Then delete the folder `packages/db/migrations`, run `git checkout <that branch> -- packages/db/migrations`, and generate yours again. Do not edit `meta/_journal.json`. If you had already run your old migration locally, start over locally (below).

5. The version before has to work on the new tables too: it runs next to the new one during a deploy, and again after a [roll back](#roll-back). So first add, and take away one version later. CI refuses SQL that drops, renames, changes a type or adds a rule, unless the first line of the migration says why the version before does not need it: `-- contract: <why>`.

Run `npm run db:migrate` before starting the new version. On production a person does this: [Deploy](#deploy).

## Stop

Both services finish their work on SIGTERM and exit within 8 seconds. Give them at least 10 before killing them.

## Made-up data locally

`npm run db:seed` adds sellers, cards, items, shows and booths to the local database, for someone who wants to look at something. It takes a few seconds. It refuses a database that is not on this computer, and one that has items already. Nothing has a photo, and nobody can sign in as one of these sellers.

## Start over locally

This deletes your local database:

```bash
docker compose down --volumes
```
