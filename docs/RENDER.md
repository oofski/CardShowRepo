# A test version online, at Render

For a version that you and a few people try on real phones, before the first show. You need a browser and a password manager, and for step 3 a computer with [Node](https://nodejs.org). Nobody can pay online in it.

**Nobody has done this yet.** The file `render.yaml` fits the rules that Render has published (2026-12-28), and our programs run with its settings in the order below, with a database, a sign-in and a photo storage of our own in place of Supabase (`test/check-render.ts`). Where a button has another name, tell the builder.

| What | Costs |
| --- | --- |
| Render: website, API and worker on the smallest plan that never sleeps, and the button from step 4 | 3 x $7 and about $1 a month |
| Supabase: database, sign-in, photos | Free is enough to try it. $25 a month (Pro) before real people use it, because of the backups |
| Codes for the sign-in | Nothing: in a test they are fixed |

**Whoever has the address can open it,** the website and the app behind it. No search engine is let in. So give it only to people who try it.

## 1. Supabase

1. Make a project in the region **West US (Oregon)**. The servers at Render stand there too (`region` in `render.yaml`), and neither can be moved later. For the password of the database take 30 letters and digits, no other signs, and save it.
2. Set the pool to 45 connections (Database, Settings, Connection pooling).
3. Save these five values. `<project>` are the 20 letters in the address of the dashboard.

   | Name | Where it is |
   | --- | --- |
   | `MIGRATE_DATABASE_URL` | The button **Connect**, then **Session pooler**. Put the password in the place of `[YOUR-PASSWORD]`. It has port 5432 |
   | `DATABASE_URL` | The same, with two changes: `postgres.<project>` at the beginning becomes `app_service.<project>`, and the password is another one: 30 letters and digits that you make up now. The app gets it in step 4 |
   | `AUTH_URL` | `https://<project>.supabase.co/auth/v1` |
   | `STORAGE_URL` | `https://<project>.supabase.co/storage/v1` |
   | `AUTH_PUBLISHABLE_KEY` | Project Settings, API Keys: `sb_publishable_...` |
   | `SUPABASE_SECRET_KEY` | The same page: `sb_secret_...`. **It opens everything** |

## 2. Phone numbers instead of mails

Nobody needs a service for mails or text messages to try it. At Supabase switch on the sign-in by phone. It asks for a company that sends the messages: choose Twilio and type anything. Under the test numbers write one for each person, with a code, such as `12025550101=123456,12025550102=123456`, and a day in a few weeks on which they end. Nothing is sent to them. **Whoever knows such a number and its code can sign in as that person.** In step 4 the same numbers, without the codes, go into `TEST_ACCOUNTS`. Then each one has an account with a confirmed number and a confirmed address (`tester-...@example.com`, which belongs to nobody), and can sell, make offers and write.

So the page for signing in asks for a test number at once, and has no field for an email address (`MAIL_CODES` is `off` in `render.yaml`). Any other number gets the answer that it is not a test number.

## 3. The settings of the sign-in

In the folder of the repository on your computer. The second command shows what it changes, and asks.

```bash
npx --yes supabase@3.8.0 login
```

```bash
APP_URL=https://dealt-cards.onrender.com npm run supabase:push -- --remote=<project>
```

Without a mail service of your own, Supabase refuses our texts for the mails on the free plan, and with them all settings of the sign-in. Then take the parts `[auth.email.template...]` out of your copy of `supabase/config.toml` first. Look at the end whether the test numbers are still there.

## 4. Render

1. Sign up with your GitHub account, and allow it this repository. **New, Blueprint**, choose the repository, and the branch `render-setup`.
2. Render reads `render.yaml` and asks for the values: the six from step 1, `TEST_ACCOUNTS`, the numbers from step 2 with commas between them, and `SUPPORT_EMAIL`, an address that you read. Then **Deploy Blueprint**. The first build takes some minutes. The worker stops with an error, and that is right: there are no tables yet.
3. **Open `dealt-cards-set-up`, Runs, Trigger Run.** It makes the tables, gives the app its password, makes the place for the photos, looks at Supabase, and makes the test accounts. At the end its log says `READY`. Whoever signed in with a test number before that signs out and in again once. With `STOPPED` it also says what to correct. After a changed value click **Manual Deploy** first, and then **Trigger Run** again. It can run as often as you like.
4. Open `dealt-cards-worker`, **Manual Deploy**, Deploy latest commit.
5. In the settings of the Blueprint set **Auto Sync** to No. From then on nothing changes unless you click.

## 5. Look

1. `dealt-cards` shows its address at the top, such as `https://dealt-cards.onrender.com`. That is the website. **"Cards" and "Sign in" at its top lead into the app.** When the name was taken, Render has added some letters, and everything works all the same.
2. The address of `dealt-cards-api` with `/status` behind it says `ok` three times, two minutes after the worker has started.
3. Sign in on your phone with a test number and its code, and open a shop. Then make yourself an admin: [Accounts](RUNBOOK.md#accounts), in the SQL editor of Supabase. As an admin add a show that is open today.
4. Go through [part 4 of the list](SIGN_OFF.md#4-try-it-with-two-phones-before-the-first-show) with a second person and twenty real slabs. Where it says email, take a test number, and leave out the line with "Confirm it".
5. Look for `PhotoProcessNotLocked` in the logs of `dealt-cards-worker`. It means that photos of strangers are read with less protection there. For a test with people you know that is fine. Tell the builder.

## A new version

One after the other, and each with **Manual Deploy**, Deploy latest commit: `dealt-cards-set-up` and then its **Trigger Run** until it says `READY`, `dealt-cards-api`, `dealt-cards-worker`, `dealt-cards`. For a way back each service has **Rollback**. The tables stay as they are, and the version before can work with them.

## Before real people use it

- A project of its own at Supabase on the plan Pro, with real text messages and a real mail service, and `APP_ENV` is `production`. Take `MAIL_CODES` out, so that people can sign in with their email: [Set up the Supabase project](RUNBOOK.md#set-up-the-supabase-project). The test numbers must not be there, and `TEST_ACCOUNTS` neither: with it `dealt-cards-set-up` stops.
- Two projects at Sentry, one for Node.js and one for the browser, and their addresses as `SENTRY_DSN`. Until then nobody hears of a mistake, and you have to look into the logs.
- `1c-2g` for the API and the worker in `render.yaml` ($25 a month each). The load test ran with that much memory.
- Backups at another company ([Backup](RUNBOOK.md#backup)), and somebody who is called when the site is down.
- What stands in part 1 of [FOUNDER.md](FOUNDER.md) before a pilot and before the website goes online.

## What is different at Render

- Two addresses, one for the website and the app and one for the API. Render cannot send one part of an address to another service.
- `CLIENT_ADDRESS` is `header:cf-connecting-ip`. Everybody comes through Cloudflare, which writes this header itself and refuses whoever brings one along ([Render](https://render.com/articles/host-pocketbase-on-render)). Try it as in [The address of the caller](RUNBOOK.md#the-address-of-the-caller) before real people come.
- The disk of a service can be written to, and it has the usual rights of a container. Our images run without root all the same.
- Render hands all settings of a service to the build of its image. Our Dockerfiles name none of them, so none stays in the image. A test holds that.
- Logs stay for 7 days.
- To stop paying, suspend or delete the services one by one. Whoever only deletes a part of `render.yaml` still pays.
