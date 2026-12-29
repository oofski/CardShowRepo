# A test version online, at Render

For a version that you and a few people try on real phones, before the first show. You need a browser and a password manager. The builder does step 3. Nobody can pay online in it.

**Nobody has done this yet.** The file `render.yaml` fits the rules that Render has published (2026-12-28), and our programs run with its settings in the order below, with servers of our own in place of Supabase (`test/check-render.ts`). Where a button has another name, tell the builder.

| What | Costs |
| --- | --- |
| Render: website, API and worker on the smallest plan that never sleeps, and the button from step 4 | 3 x $7 and about $1 a month |
| Supabase: database, sign-in, photos | Free is enough to try it. $25 a month (Pro) before real people use it, because of the backups. [What free means](#what-free-means-at-supabase) |
| Codes for the sign-in | Nothing: in a test they are fixed |

**Whoever has the address can open it,** the website and the app behind it. No search engine is let in. So give it only to people who try it.

## 1. Supabase

1. Make a project in the region **West US (Oregon)**. The servers at Render stand there too (`region` in `render.yaml`), and neither can be moved later. For the password of the database take 30 letters and digits, no other signs, and save it.
2. Set the pool to 45 connections (Database, Settings, Connection pooling).
3. Save these six values. `<project>` are the 20 letters in the address of the dashboard.

   | Name | Where it is |
   | --- | --- |
   | `MIGRATE_DATABASE_URL` | The button **Connect**, then **Session pooler**. Put the password in the place of `[YOUR-PASSWORD]`. It has port 5432 |
   | `DATABASE_URL` | The same, with two changes: `postgres.<project>` at the beginning becomes `app_service.<project>`, and the password is another one: 30 letters and digits that you make up now. The app gets it in step 4 |
   | `AUTH_URL` | `https://<project>.supabase.co/auth/v1` |
   | `STORAGE_URL` | `https://<project>.supabase.co/storage/v1` |
   | `AUTH_PUBLISHABLE_KEY` | Project Settings, API Keys: `sb_publishable_...` |
   | `SUPABASE_SECRET_KEY` | The same page: `sb_secret_...`. **It opens everything** |

## 2. Phone numbers instead of mails

Nobody needs a service for mails or text messages to try it. At Supabase switch on the sign-in by phone. It asks for a company that sends the messages: choose Twilio and type anything. Under the test numbers write `<number>=<code>` for each person, with commas between them, and a day in a few weeks on which they end. Nothing is sent to them.

- **The number** has 11 digits: `1`, the area code of a city, `55501`, and two digits that you make up. Nobody has such a number.
- **The code** has 6 digits that you make up, for each person another one. Never `123456` or a date.

**Whoever knows such a number and its code can sign in as that person,** from anywhere and as often as they like, and everybody can read this page. So make up your own, and tell each person only theirs.

In step 4 the same numbers, without the codes, go into `TEST_ACCOUNTS`. Then each one has an account with a confirmed number and a confirmed address (`tester-...@example.com`, which belongs to nobody), and can sell, make offers and write.

Without payments an offer needs a table at a show that is on, and only an admin can add a show. So the button also adds one, **Test Show**, open day and night for two weeks. A seller adds a table there, with any number. When it is over, press the button again.

So the page for signing in asks for a test number at once, and has no field for an email address (`MAIL_CODES` is `off` in `render.yaml`). Any other number gets the answer that it is not a test number.

## 3. The settings of the sign-in

**The builder does this.** It takes [Node](https://nodejs.org) and the files of the branch `render-setup`, because `main` does not have them: on GitHub choose the branch, then Code, Download ZIP. In that folder the first command asks you to sign in at Supabase. The second one shows what it changes, and asks.

```bash
npx --yes supabase@3.8.0 login
```

```bash
APP_URL=https://dealt-cards.onrender.com npm run supabase:push -- --remote=<project>
```

On Windows the second one is two lines in the Command Prompt: `set APP_URL=https://dealt-cards.onrender.com`, and then `npm run supabase:push -- --remote=<project>`.

Without a mail service of your own, Supabase refuses our texts for the mails on the free plan, and with them all settings of the sign-in. Then take the parts `[auth.email.template...]` out of the copy of `supabase/config.toml` first. Look at the end whether the test numbers are still there.

## 4. Render

1. Sign up with your GitHub account, and allow it this repository. **New, Blueprint**, choose the repository, and the branch `render-setup`.
2. Render reads `render.yaml` and asks for the values: the six from step 1, `TEST_ACCOUNTS`, the numbers from step 2 with commas between them, `SUPPORT_EMAIL`, an address that you read, and `APP_URL`: `https://dealt-cards.onrender.com`. Then **Deploy Blueprint**. The first build takes some minutes. When the one of `dealt-cards` ends with `package.json: not found`, tell the builder.
3. Look at the page **Environment** of each of the four services. No value may be empty: Render copies some from one to the other. If one is, go on as in [When it says STOPPED](#when-it-says-stopped), point 2.
4. **Open `dealt-cards-set-up`, Runs, Trigger Run.** It makes the tables, gives the app its password, makes the place for the photos, looks at Supabase, and makes the test accounts. It can take some minutes. The last lines of its log say `READY`, or `STOPPED` and what to do. Whoever signed in with a test number before that signs out and in again once. It can run as often as you like.
5. In the settings of the Blueprint set **Auto Sync** to No. From then on nothing changes unless you click.

Until it says `READY`, the worker only writes `the database does not let the worker in`. That is right, and it starts by itself at most two minutes after that.

### When it says STOPPED

1. **Correct the value where you have typed it:** `MIGRATE_DATABASE_URL` and `TEST_ACCOUNTS` at `dealt-cards-set-up`, `SUPPORT_EMAIL` at `dealt-cards`, and all others at `dealt-cards-api`. Environment, Edit, and then **Save and deploy**.
2. **Was it at `dealt-cards-api`?** The others only have a copy, and a deploy does not renew it. Open the Blueprint and click **Manual sync**. Then look whether the new value stands at `dealt-cards-set-up`. If not, type it there, at `dealt-cards-worker` and at `dealt-cards` too, wherever its name is in the list. Then **Manual Deploy**, Deploy latest commit, of these three, unless Render has begun one by itself.
3. When the deploy of `dealt-cards-set-up` is done: Runs, **Trigger Run** again.

- **`it signs with the old shared secret`:** at Supabase, Project Settings, JWT Keys, click "Migrate JWT secret", and after that "Rotate keys". Then only point 3.
- **You want another password for the app** (in `DATABASE_URL`)? First suspend `dealt-cards-api` and `dealt-cards-worker`, because after too many tries with the old one Supabase lets nobody in for some minutes. Then points 1 to 3, but with **Save only**, and only `dealt-cards-set-up` is deployed. When it says `READY`, resume the two and deploy them.

## 5. Look

1. `dealt-cards` shows its address at the top, such as `https://dealt-cards.onrender.com`. That is the website. **It asks people to join the waitlist. The app is at the same address with `/cards` behind it.** When the name was taken, Render has added some letters, and everything works all the same.
2. The address of `dealt-cards-api` with `/status` behind it says `ok` three times, four minutes after `READY`.
3. Sign in on your phone with a test number and its code, and open a shop. Then make yourself an admin: [Accounts](RUNBOOK.md#accounts), in the SQL editor of Supabase. As an admin you can add more shows. The Test Show is open already.
4. Go through [part 4 of the list](SIGN_OFF.md#4-try-it-with-two-phones-before-the-first-show) with a second person and twenty real slabs. Where it says email, take a test number, and leave out the line with "Confirm it".
5. Look for `PhotoProcessNotLocked` in the logs of `dealt-cards-worker`. It means that photos of strangers are read with less protection there. For a test with people you know that is fine. Tell the builder.

## A new version

1. Has `render.yaml` changed? The builder tells you. Then open the Blueprint and click **Manual sync**, or the change never arrives.
2. One after the other, and each with **Manual Deploy**, Deploy latest commit: `dealt-cards-set-up` and then its **Trigger Run** until it says `READY`, `dealt-cards-api`, `dealt-cards-worker`, `dealt-cards`. **Before the last one, wait until the log of `dealt-cards-worker` says `shutdown complete`:** for two minutes the worker of the version before runs next to the new one and makes photos in the old way.

For a way back each service has **Rollback**. The tables stay as they are, and the version before can work with them.

## Your own domain

1. At `dealt-cards`, Settings, Custom Domains, add the domain without `www`. Render adds the one with `www` by itself.
2. Where you bought the domain, open its DNS page. The `A` entry with the name `@` gets the value `216.24.57.1`, and there must be only one. The `CNAME` entry with the name `www` gets `dealt-cards.onrender.com`. Leave all others: `MX` and `TXT` are for your email.
3. Wait until both addresses open with https. The certificate can take some minutes.
4. Set `APP_URL` to the new address at all four services, and `FORMER_APP_URLS` of `dealt-cards` to `https://dealt-cards.onrender.com`. Then deploy all four, and set the same address in Supabase (Authentication, URL Configuration).
5. Everybody signs in once more. The old address leads to the new one: [A new address](RUNBOOK.md#a-new-address).

## Before real people use it

What changes in `render.yaml` arrives as in [A new version](#a-new-version).

- A project of its own at Supabase on the plan Pro, with real text messages and a real mail service, and `APP_ENV` is `production` in `render.yaml`. Take `MAIL_CODES` out there, so that people can sign in with their email: [Set up the Supabase project](RUNBOOK.md#set-up-the-supabase-project). The test numbers must not be there, and `TEST_ACCOUNTS` neither: with it `dealt-cards-set-up` stops.
- Two projects at Sentry, one for Node.js and one for the browser, and their addresses as `SENTRY_DSN` on the page Environment: that for the browser at `dealt-cards`, the other one at the three others. Until then nobody hears of a mistake, and you have to look into the logs.
- A larger plan in `render.yaml`. For the first show the [runbook](RUNBOOK.md#load) asks for 1 processor and 1 GB for the API, and 2 processors and 2 GB for the worker. At Render that is `1c-2g` ($25 a month) and `2c-4g` ($85). It is a guess, and nobody has tried a show with these sizes.
- Backups at another company ([Backup](RUNBOOK.md#backup)), and somebody who is called when the site is down.
- What stands in part 1 of [FOUNDER.md](FOUNDER.md) before a pilot and before the website goes online.

## What is different at Render

- Two addresses, one for the website and the app and one for the API. Render cannot send one part of an address to another service.
- `CLIENT_ADDRESS` is `header:cf-connecting-ip`. Everybody from the internet comes through Cloudflare, which writes this header itself and refuses whoever brings one along ([Render](https://render.com/articles/host-pocketbase-on-render)). Only other services in the same workspace at Render reach the API without it, and they can write any address there. So put nothing there that is not ours. Try it as in [The address of the caller](RUNBOOK.md#the-address-of-the-caller) before real people come.
- The disk of a service can be written to, and it has the usual rights of a container. Our images run without root all the same.
- Render hands all settings of a service to the build of its image. Our Dockerfiles name none of them, so none stays in the image. A test holds that.
- Logs stay for 7 days.
- To stop paying, suspend or delete the services one by one. Whoever only deletes a part of `render.yaml` still pays.

## What free means at Supabase

- **5 GB of traffic a month,** for all your free projects together. The worker takes about 2 of them, also while nobody uses the app, and each photo that somebody looks at comes on top. When they are used up, Supabase writes you a mail, and later stops the project until the next month or until you take Pro. Look now and then: Organization, Usage. To save it, suspend `dealt-cards-worker` while nobody tries the app.
- **A free project that nobody uses for a week can be paused.** You get a mail before. "Restore" in its dashboard brings everything back.
