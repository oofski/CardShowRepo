# Sign-off for M7

**Open.** The builder has prepared and tested everything, but the plan says that a person signs M7 off. That is you. Write a date next to each point.

**Sign when parts 1 and 2 are done.** Parts 3 and 4 need a real server or the app, which do not exist yet. They have to be done before the first show, and the signature does not wait for them.

## 1. Look at it (about 20 minutes)

Every change goes through seven checks. Open [the checks of the pull request](https://github.com/oofski/CardShowRepo/pull/8/checks). A green tick means that all of it worked, and one mistake makes it red.

| | Point | Where you see it |
| --- | --- | --- |
| [ ] | No known hole in the packages we use | The check **packages** |
| [ ] | No password or key in the code, not even in old versions | The check **secrets** |
| [ ] | Nobody can see or change what belongs to someone else | The check **checks**. It tries every address of the API as 21 kinds of people |
| [ ] | Nobody can flood us | **checks**. One person sends 100 requests at a time and another writes to everybody. Both are stopped, and everybody else gets each answer at the first try |
| [ ] | Wrong passwords are slowed down | The check **fresh-clone**. It sends 40 wrong passwords to the real sign-in server. The later ones are refused, and another phone can still sign in |
| [ ] | Only real pictures of the right size get in | **checks** sends a web page, a drawing that can load other files, a broken photo, a moving picture and one with far too many pixels. **fresh-clone** sends a file that is too large to the real photo server. Each is refused |
| [ ] | The app runs without payments | **checks**. A whole day at a show with payments off, for sellers, visitors and an admin |
| [ ] | A backup can be brought back | The check **restore**. It makes one, brings it back into an empty project, signs in there and opens a photo |
| [ ] | It carries a show | The table of the load test under M7 in [PROGRESS.md](PROGRESS.md). It says "all targets met" for 340 people and for 6,000 on a weekend. Adding photos and lists is not part of it |
| [ ] | Two people never get the same card | **checks**. 50 people accept at the same moment, and one gets it |
| [ ] | The rules between app and server are fixed | The file [contract.json](../apps/api/contract.json) is there. From now on they only grow |

## 2. Agree to it

- [ ] Backups are at ____ and not at Supabase. The password is at ____ and at ____. Without it nobody can help us.
- [ ] Up to ____ hours of data can be lost: 24 with a daily backup, 1 on show days.
- [ ] While nobody can buy a plan, sellers have 50 published cards. More only when you or another admin gives them the plan.
- [ ] The numbers for the limits, above all 20 new conversations an hour and 60 a day.
- [ ] These gaps stay open:
  - Whoever steals the phone session of someone can add their own number to that account. The owner only gets a mail.
  - Whoever gets an old phone number gets the account.
  - Everyone can see which table has which cards at what price.
  - One attacker in a hall can stop searches for people there who are not signed in. For those who are signed in they go on.
  - One person can use up our text messages for an hour.

**M7 signed off by:** ____________ **on:** ____________

## 3. Do it with a real server (about an hour, before the first show)

| | Point | How |
| --- | --- | --- |
| [ ] | Merge the pull requests, from 1 upwards | On GitHub. Until then the daily check of packages does not run |
| [ ] | Protect the main branch | GitHub, Settings, Rules: only through a pull request, with green checks. Also switch on Dependabot, secret scanning, code scanning and two-step sign-in |
| [ ] | Set up Supabase as in the [RUNBOOK](RUNBOOK.md#set-up-the-supabase-project) | No line of `npm run supabase:diff` then says `[update]`. Lines with `[remote-only]` are what was set by hand |
| [ ] | Raise the limit for emails to 300 an hour | At Supabase: Authentication, Rate Limits. Only possible once there is a mail service |
| [ ] | Wrong passwords are slowed down there too | The command in the [RUNBOOK](RUNBOOK.md#set-up-the-supabase-project), step 7. It sends 60 wrong ones. About 30 are answered with 400, and the others are refused with 429. A phone on mobile data can still sign in |
| [ ] | Two admins with a code on their phone | Both sign in once |
| [ ] | Put the app on the real host and take it back once | With the [RUNBOOK](RUNBOOK.md), "Deploy" and "Roll back". A person does it |
| [ ] | Bring back a real backup | [RUNBOOK](RUNBOOK.md#restore-drill), "Restore drill". People go on using the app meanwhile. It took ____ minutes. Sign-in and a photo worked, and the drill project is deleted again |
| [ ] | The backups have a place of their own | A bucket that you made by hand, with a key that may only use this bucket. A project for trying things out has another one |
| [ ] | The alarm reaches your phone | A monitor asks `/status` once a minute. Stop the worker for 10 minutes. A message comes |
| [ ] | The database lets enough requests in | At Supabase the pool size is 45 ([RUNBOOK](RUNBOOK.md#connections)) |
| [ ] | The photo process is locked in on the real host | No report "PhotoProcessNotLocked" at Sentry |
| [ ] | Try the page "The site is down at a show" once | The person who is called is ____ |

## 4. Try it with the app (after M8, before the first show)

| | Point | How |
| --- | --- | --- |
| [ ] | Nobody can flood us | Tap "message" for 21 sellers, quickly one after the other. The 21st has to wait about three minutes, and another account goes on |
| [ ] | Only pictures get in | Try to upload a PDF as a photo. It is refused |
| [ ] | The app runs without payments | No "Ships", no bids, no plans to buy. Offers at the table, holds and "sold" work |
| [ ] | The server sees the right address of a phone | As an admin open the overview without Wi-Fi. "yourNetwork" is the number that a page like "what is my IP" shows |
