# Sign-off for M7

**Open.** The builder has prepared and tested everything, but the plan says that a person signs M7 off. That is you. Go through the list and write a date next to each point.

## Look at it (about 30 minutes)

| | Point | How you see it yourself |
| --- | --- | --- |
| [ ] | No known hole in the packages we use | On GitHub: Actions, Security, job "packages" is green |
| [ ] | No password or key in the code, not even in old versions | The same page, job "secrets" is green |
| [ ] | Nobody can see or change what belongs to someone else | Actions, CI, job "checks" is green. In it every address of the API is tried as 21 kinds of people |
| [ ] | Nobody can flood us | With a test account write to 21 sellers. The 21st is refused, and another account goes on |
| [ ] | Wrong passwords are slowed down | Nobody can type fast enough to see it, so there is a command: [RUNBOOK](RUNBOOK.md#set-up-the-supabase-project), step 7. It sends 40 wrong ones, and the last ones are refused with 429. A phone on mobile data can still sign in |
| [ ] | Only real pictures of the right size get in | Try to upload a PDF as a photo. It is refused |
| [ ] | The app runs without payments | Open it: no "Ships", no bids, no plans to buy. Offers at the table, holds and "sold" work |
| [ ] | It carries a show | Read the report of the load test in [PROGRESS.md](PROGRESS.md). It says "all targets met" for 340 people and for 6,000 on a weekend |
| [ ] | Two people never get the same card | Named in [PROGRESS.md](PROGRESS.md): 50 people accept at the same moment, one gets it |
| [ ] | The rules between app and server are fixed | Open the documentation page on staging. From now on it only grows |

## Do it (about an hour, before the first show)

| | Point | How |
| --- | --- | --- |
| [ ] | Merge the pull requests, from 1 upwards | On GitHub. Until then the daily check of packages does not run |
| [ ] | Protect the main branch | GitHub, Settings, Rules: only through a pull request, with green checks. Also switch on Dependabot, secret scanning, code scanning and two-step sign-in |
| [ ] | Set up Supabase as in the [RUNBOOK](RUNBOOK.md#set-up-the-supabase-project) | No line of `npm run supabase:diff` then says `[update]`. Lines with `[remote-only]` are what was set by hand |
| [ ] | Raise the limit for emails to 300 an hour | At Supabase: Authentication, Rate Limits. Only possible once there is a mail service |
| [ ] | Two admins with a code on their phone | Both sign in once |
| [ ] | Put the app on the real host and take it back once | With the [RUNBOOK](RUNBOOK.md), "Deploy" and "Roll back". A person does it |
| [ ] | The server sees the right address of a phone | As an admin open the overview without Wi-Fi. "yourNetwork" is the number that a page like "what is my IP" shows |
| [ ] | Bring back a real backup | [RUNBOOK](RUNBOOK.md), "Restore". It took ____ minutes. Sign-in and photos worked |
| [ ] | The alarm reaches your phone | Stop the worker for 10 minutes. A message comes |
| [ ] | The photo process is locked in on the real host | No report "PhotoProcessNotLocked" at Sentry |
| [ ] | Try the page "The site is down at a show" once | The person who is called is ____ |

## Agree to it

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