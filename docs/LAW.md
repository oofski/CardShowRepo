Draft. Not in force. Written from the code by the builder, for the lawyer. No legal advice, and no text for the website.

# What the software does with people and their data

For the lawyer who writes the terms and the privacy notice. Part A says what we keep, part B which rules the software has already, and part C what is missing. Each line was read in the code, and the last column says in which file. Q and a number is a question in [DECISIONS.md](DECISIONS.md), D and a number a decision there.

- **There is no server for the public yet,** and no company was chosen that would keep the data. So everything about hosting has a blank: ______.
- **Nobody can pay online.** The software for it is finished, and it is switched off: the servers do not start in production with it (`packages/config/src/env.ts`). What only exists with payments is marked **[payments]**.
- Prices and times are settings. Their names and values stand here in brackets, and a test compares them with `packages/config/src/business.ts`. Times are in minutes there.

## A. What we keep

We ask for no date of birth, no copy of an ID, no place where somebody is, and no contacts of a phone. We set no cookie, count no visitors and show no advertising.

**What has an end by itself:**

| What | How long | Read in |
| --- | --- | --- |
| News in the app, and the addresses of phones that get news | 90 days (`notifications.keepDays` = 90). For a phone they begin anew each time that somebody opens the app there | `apps/worker/src/news.ts` |
| What we remember about which cards somebody was told of | The same, once the card is not for sale any more | `apps/worker/src/news.ts` |
| Emails and phone numbers on the waitlist of the website | 365 days after the first time (`waitlist.keepDays` = 365), or as soon as an admin takes one out. In the backups up to 31 days more | `apps/worker/src/news.ts` |
| Uploads of photos that nobody has finished | 3 hours | `apps/worker/src/photos/process.ts` |
| Pictures of a card on white, which its seller has asked for to upload them to another store. Each is a copy of the picture that buyers see, on another ground | 3 hours, or until the photo is deleted or its picture is made again. They are in no backup | `apps/worker/src/photos/process.ts`, `backup/backup.sh` |
| Photos of cards that we could not use | 7 days (`photos.showRejectedMinutes` = 10080) | `apps/worker/src/photos/process.ts` |
| Jobs, which only have ids in them | 7 days after they ran, 14 when they never ran | `packages/db/src/queue.ts`, and the defaults of the package pg-boss |
| Backups | 30 days, unless somebody sets another number. Photos that were deleted stay a day longer | `backup/backup.sh` |

**Nothing else has an end.** It stays until somebody deletes it, and most of it nobody can delete in the app. There is no way in the app to delete an account or to get a copy of all of one's data (Q88).

In the tables below, "we" are the people who can open the database. An "admin" uses the pages for admins in the app, and sees less.

### The waitlist of the website

| What | From whom, and what for | How long | Who sees it | How it goes | Read in |
| --- | --- | --- | --- | --- | --- |
| Email address, a phone number of the United States if they typed one, and when: `app.waitlist`. Until 1.0.22 the form also asked whether somebody sells, buys or runs shows, and for a city or show. No name, no network address, no browser | Whoever types it on /waitlist. Nobody checks whose address or number it is. To tell them when the app opens | 365 days | We. Admins see all of it in the app, and whether somebody with an account has confirmed the same email (D70). That is not written down. They can also download the whole list as a file. The history has who took it, when, and how many people were in it | By itself. Or somebody asks by mail, and an admin takes them out. A file that was downloaded is outside of all this | `packages/db/src/schema/waitlist.ts`, `apps/api/src/waitlist.ts` |

The software sends no mail and no text message to these people. We want to write to them once, when the app opens. The page says "18+ only. We only email or text you about the opening, and delete your details after 365 days". Whoever has joined reads how to leave the list. It links to the privacy notice as soon as there is one (`apps/web/src/site/WaitlistForm.tsx`, `apps/web/src/site/Waitlist.tsx`).

### Signing in

There is no password. People get a code by email or by text message. Supabase Auth does it, with tables of its own (`auth...`).

| What | From whom, and what for | How long | Who sees it | How it goes | Read in |
| --- | --- | --- | --- | --- | --- |
| Email address and phone number, and when each was confirmed: `auth.users`, `auth.identities`, and a copy in `app.users` | The person, to sign in. Both together are the first level, which offers, messages and selling need | No end | The person, and we. Admins in the app, in a list of everybody and on the page of a person (D70). That is not written down. **Everybody with an email address of our company can become an admin by themselves,** by signing in with Microsoft and setting up a second step (D72). Admins also see who else is one, with the email address. No buyer, no seller and nobody who works for a shop sees them. An owner sees the address that they have invited themselves | By hand. The person can add the one that is missing. Another email address is changed by us | `packages/db/src/schema/accounts.ts`, `apps/api/src/routes/me.ts`, `apps/api/src/admin-people.ts`, `apps/api/src/admin-sellers.ts` |
| Email address or phone number of somebody who only asked for a code, or typed it and never chose a name: `auth.users` | The person | No end. Nobody cleans up | We | By hand | Seen in the database of the sign-in server on our own machine |
| Each sign-in: network address, name of the browser, times: `auth.sessions` | The browser. Supabase writes it, and we do not use it | Until the sign-out. We have set no end. Not in the backups | We | The person signs out, on this phone or on all | The same, and `backup/backup.sh` |
| The history of sign-ins and of changes to them: `auth.audit_log_entries`. It has the email address or phone number, and for the second step of an admin the network address too | Supabase, to find out who got into an account | No end. In the backups | We | By hand | The same, and `docs/RUNBOOK.md` ("Set up the Supabase project") |
| What Microsoft says about somebody of our team who signs in there: name, email address, and the ids of the person and of our company at Microsoft: `auth.identities`, `auth.users` | Microsoft | No end | We | By hand | `apps/web/src/auth/microsoft.ts`, `docs/RUNBOOK.md` ("The door for the team") |
| The second step of admins: `auth.mfa_factors`, `auth.mfa_challenges` | The admin | No end. The challenges are not in the backups | We | By hand | The same, and `supabase/config.toml` |
| Since when a person has signed out everywhere: `app.users` | The person | No end | We | Not at all | `apps/api/src/accounts.ts` |

### The account

| What | From whom, and what for | How long | Who sees it | How it goes | Read in |
| --- | --- | --- | --- | --- | --- |
| Short name and name (of the person or the shop): `app.users` | The person | No end | Of sellers everybody, and of those who show their collection. Of buyers the seller whom they write or make an offer to, and everybody where the buyer wants it (bids and purchases). Admins see a list of everybody and can search it, without a report. That is not written down | The name can be changed, the short name never (D13) | `apps/api/src/routes/me.ts`, `apps/api/src/listings.ts`, `apps/api/src/public-bids.ts`, `apps/api/src/routes/admin.ts` |
| That the person is 18 or older, and when they said so: `app.users` | The person ticks a box | No end | We | Not at all | `apps/api/src/accounts.ts` |
| Which terms they have agreed to, and when: `app.users`, and every earlier yes in `app.audit_log` | The person ticks a box, or taps "I agree". Only once there are terms | No end | The person, and we | Not at all | `apps/api/src/accounts.ts` |
| Since when they show their collection to everybody, and since when they take no offers for its cards: `app.users`, and for one card `app.items`. Each time that they change one of these is in the history | The person, with a button, below a list of what others see | Until they hide it. The history has no end | Everybody sees whether it is there, and whether a card takes offers at the moment, but not why not | The person | `apps/api/src/own-collection.ts` |
| Level, whether we trust them, whether they are locked out or an admin: `app.users` | We, and Stripe **[payments]** | No end | The person, and admins. Everybody only sees whether a card can be sent | By an admin | `packages/db/src/schema/accounts.ts`, `apps/api/src/listings.ts` |
| What we told somebody about a card, a rating or their account, why, and their answer: `app.notices` | An admin, and the person | No end | The person, who never learns which admin it was. Admins | Not at all | `packages/db/src/schema/moderation.ts` |

### Selling

| What | From whom, and what for | How long | Who sees it | How it goes | Read in |
| --- | --- | --- | --- | --- | --- |
| The shop and its plan: `app.seller_accounts` | The owner, and an admin who gives a plan | No end | The owner. Those who work there see the plan, and admins too | Not at all | `packages/db/src/schema/accounts.ts`, `apps/api/src/admin-sellers.ts` |
| Who works for whom: `app.seller_members` | The owner | Until the owner takes them out | The owner sees the list. Buyers never learn who of a shop has acted | The owner. People cannot leave by themselves (Q101) | `apps/api/src/sellers.ts` |
| Email addresses of people who were invited to a shop, also of those who have no account: `app.seller_invites` | The owner | No end. The invitation counts for 7 days (`windows.staffInviteMinutes` = 10080) | The owner as long as it is open, and the person | Not at all. It is only marked as over | `apps/api/src/sellers.ts` |
| Cards and boxes: what it is, number of the slab, price, who may see it: `app.items`, and a copy of the public ones for the search: `app.listings` | The seller | No end | The shop. Everybody what is published. A card that is "coming soon" shows no price. Never how long a card has been there. Admins also what a card that we have taken down was at that moment | The seller, as long as there was no offer for it and we have not taken it down | `apps/api/src/items.ts`, `apps/api/src/listings.ts`, `apps/api/src/admin-items.ts` |
| What the seller has paid for a card: `app.items`. Costs such as a table or gas, with a note: `app.expenses` | The owner | No end | Only the owner. Not those who work there, not admins | The owner. Amount and day of a cost that was deleted stay in the history, the note does not | `apps/api/src/pnl.ts` |
| Cards and boxes that a seller has typed in, with the person who did it: `app.cards`, `app.sealed_products`. Two that were the same: `app.card_joins` | The seller, or an admin | As long as something uses them | Everybody once a copy is published. Only admins see who typed it in | With the last thing that uses them | `apps/api/src/catalog.ts`, `apps/api/src/admin-cards.ts`, `packages/db/src/schema/catalog.ts` |
| That a file with a list of cards was imported, by whom, and a number that is made from the file: `app.item_imports` | The seller. So that the same file does not count twice | No end | We | Not at all | `packages/db/src/schema/inventory.ts` |
| Photos of cards: `app.item_photos`, and the files in Supabase Storage | The seller | No end | Everybody those of published cards. The link to a photo works for an hour (`photos.viewLinkMinutes` = 60) | The seller, at once. In the backups up to 31 days more | `apps/worker/src/photos/process.ts`, `apps/api/src/photos.ts` |
| Cards that somebody keeps in their collection, also without a shop, and since when each is in there: `app.items`, with a line of its own in `app.seller_accounts` that is no shop. Up to 1,000 cards for each person (`collections.cards` = 1000) | The person. To look at them, and to show them when they want that | No end | At first only the person, and those who work in their shop, if they have one. **Once the person shows the collection, everybody**, also without an account: name, short name, what each card is, grade, serial number, and the pictures of front and back, in which the number of a slab can be read. Never what it cost, when it came, a phone number or an email address. Search engines only when we let them in | The person hides all of it at once, or deletes a card. One that somebody has made an offer for they can only take out, and it stays kept. A link to a photo that is open works for up to an hour more, and a search engine forgets later. We can take a card down | `apps/api/src/own-collection.ts`, `apps/api/src/public-collections.ts`, `packages/db/src/collections.ts` |
| Of the front and back of every card, in a slab or not, also the whole photo, with everything around it, such as a room or a hand | The seller. To make the picture again | As long as the photo | Only the shop | With the photo | `packages/domain/src/photos.ts` |
| At which show and table a seller stands: `app.booths` | The seller, or the show | No end | Everybody, from the moment when the seller says it until the show is over, so also days before the show (Q28) | The seller, until the show is over | `apps/api/src/booths.ts`, `packages/db/src/schema/shows.ts` |

When and where a photo was taken is removed from the file (`apps/worker/src/photos/pictures.ts`). The software compares numbers of slabs, and never faces or places.

### Buying, offers and messages

| What | From whom, and what for | How long | Who sees it | How it goes | Read in |
| --- | --- | --- | --- | --- | --- |
| Offers and who has a card on hold, also for a card that is only shown in a collection: `app.offers`, `app.reservations` | Both sides | No end | Both sides, with everybody who works for the shop. An admin sees none | Not at all | `apps/api/src/deal-views.ts` |
| Sales and purchases with their prices: `app.sales` | Both sides. At a table the seller types in the price, and nobody can type in who has bought it | No end | Both sides. Admins those of everybody that still run, all of a sale with a problem, and on their dashboard sums of all sales, with the names of the five shops that have the most. Everybody: nothing of a sale at a table. For sales online see part B | Not at all | `apps/api/src/sale-details.ts`, `apps/api/src/admin-sellers.ts`, `apps/api/src/admin-business.ts` |
| Messages: `app.threads`, `app.messages` | Both sides | No end | Both sides, with everybody who works for the shop. An admin only after a report about one of the messages: the conversation up to the moment of that report, as long as it is open, and the reported message also after that. It is written down who has read them | Never, also not by those who wrote them | `apps/api/src/messages.ts`, `apps/api/src/admin-reports.ts` |
| Whom somebody has blocked: `app.blocks` | The person | Until they take it back. The history keeps it | Only the person. The other one is not told | The person | `apps/api/src/blocks.ts`, `apps/api/src/contacts.ts` |
| Reports, with a note, and what everybody saw of the card at that moment: `app.reports` | The person who reports, or our own check for slabs that appear twice | No end | Admins. The person reported does not learn that there was a report | Not at all | `apps/api/src/reports.ts`, `apps/api/src/notices.ts` |
| Cards that somebody looks for, with the price they would pay: `app.want_items`, `app.want_matches`. What they follow: `app.follows` | The person | No end | Only the person, and no admin. **Everybody sees two numbers that we make of it, and never who:** how many people watch an item, from 3 on (`watchers.from` = 3), and about how many look for a card, from 10 on and only in steps. Both are off until the app has said it. See part B | The person | `packages/db/src/schema/news.ts`, `apps/api/src/wants.ts`, `packages/db/src/counts.ts` |
| News in the app: `app.notifications` | We | 90 days | The person | By itself | `apps/worker/src/news.ts` |
| Phones that get news while the app is closed: `app.push_devices`. An address at the company of the browser, and two keys | The browser, after the person has allowed it. 10 phones at most (`notifications.devicesPerPerson` = 10) | Until the sign-out, or 90 days after the app was open for the last time | We. The company of the browser carries the message, which is encrypted for the phone | The person | `apps/api/src/devices.ts`, `packages/providers/src/push.ts` |

### Only with payments **[payments]**

| What | From whom, and what for | How long | Who sees it | How it goes | Read in |
| --- | --- | --- | --- | --- | --- |
| Bids: `app.bids` | The buyer | No end | The buyer. Everybody the amount and the grade, up to an hour late (`bids.shownEveryMinutes` = 60), and the name only when the buyer wants it. The seller learns who it is when they accept (Q61) | Can be taken back, and stays kept | `apps/api/src/public-bids.ts`, `packages/db/src/schema/bids.ts` |
| Name and address for parcels: `app.addresses` | The buyer, and a seller who takes a card back | No end. A new address does not delete the old one | The seller from the payment until the time to look at the card is over, or until there is a problem. The buyer that of the seller, only to send a card back. Admins only city, state and ZIP code, in a case | Not at all. After the sale the other side does not see it any more. People see and replace their own | `apps/api/src/sale-details.ts`, `apps/api/src/admin-disputes.ts` |
| Parcels and their numbers: `app.shipments` | Whoever sends it | No end | Both sides, and admins in a case | Not at all | `apps/api/src/shipments.ts` |
| Problems with a sale, what both sides say, and what we decided: `app.disputes` | Both sides, and an admin | No end | Both sides, and admins | Not at all | `apps/api/src/disputes.ts` |
| Photos for such a problem: `app.dispute_evidence`, and the files | Both sides | No end | Both sides until the sale is over, and admins | Not at all | `apps/api/src/evidence.ts` |
| Stars and comments: `app.ratings` | Both sides after a sale | No end | Everybody those of sellers, never who wrote them. Those of buyers only sellers who have to do with them | An admin can take one down. It stays kept | `apps/api/src/ratings.ts` |
| Numbers that Stripe gives a person, a shop, a payment and a plan: `app.users`, `app.seller_accounts`, `app.money_moves`, `app.chargebacks`, `app.subscriptions`, `app.webhook_events` | Stripe | No end | We. A buyer sees the last digits of their cards, which we ask Stripe for each time | A buyer can remove a card, at Stripe | `packages/db/src/schema/payments.ts`, `apps/api/src/payment-methods.ts` |

Numbers of payment cards, IDs and bank accounts go from the person to Stripe. We never get them (`packages/providers/src/stripe.ts`).

### Around all of it

| What | From whom, and what for | How long | Who sees it | How it goes | Read in |
| --- | --- | --- | --- | --- | --- |
| The history, who has changed what: `app.audit_log`. It has ids, prices and states, and no text, email address, phone number or address. Also whom somebody has blocked, and which admin has opened which report, conversation or problem | We, to find out what happened | No end | We | Not at all: the software itself cannot change or erase it (D37) | `packages/db/src/audit.ts`, `packages/db/src/grants.ts` |
| What the owner of the app wants to be different in it, and what we answer: `app.change_requests` | An admin | No end | Admins, and we | An admin, as long as nobody has begun with it | `apps/api/src/admin-changes.ts` |
| Which test buyer and which test seller an admin has: `app.test_pairs`. Only three ids. The history has when somebody began to test | An admin who taps "Be a buyer" or "Be a seller" | No end | We | By hand | `packages/db/src/schema/test-pairs.ts`, `apps/api/src/test-world/pair.ts` |
| Logs of our services: kind of request, result, time that it took. The id of a person only when they asked too often | We | At the host: about the last 5 million requests | We | The oldest go by themselves | `apps/api/src/request-log.ts`, `packages/observability/src/logger.ts` |
| The network address of whoever asks without being signed in, to count requests | The connection | Only in the memory of the API, until it is started anew or knows 100,000 of them | Nobody | By itself | `apps/api/src/limits.ts` |
| Reports about mistakes in the software, at Sentry: where in the code, name and version of the browser, number of the request | Our services, and the app on the phone | As it is set at Sentry: ______ | We | By itself | `packages/observability/src/error-reporting.ts`, `apps/web/src/report.ts` |
| Backups of all tables, sign-ins and photos | We | See above | Whoever has the password. They are encrypted before they leave us | By itself. Nothing can be taken out of one | `backup/backup.sh` |
| What the web server keeps: public answers of the API, for 5 seconds | The API | In its memory | Nobody. It writes nothing about visitors | By itself | `apps/web/src/server/reader.ts` |

**The test world of our team is no data of customers** (D73). It is a second database with the same tables and a folder of its own for photos (`apps/api/src/test-world/world.ts`). The test buyers and test shops in it are no persons: their email addresses end in example.com and their phone numbers are from 555-01xx, which belong to nobody. Those of an admin have the first name of that admin, and all others there have made-up names (D80). What our team types or photographs there itself is in no backup, and we throw it away by hand (`docs/RUNBOOK.md`, "Testing mode"). No customer gets in, and nothing of a customer is copied into it.

A report to Sentry has no text, name or email address in it. We tell Sentry not to keep the network address, but the connection itself shows it to them. The host has a proxy in front of our services, which can write down network addresses and whole web addresses. We do not know that before there is a host (Q16). Supabase has logs of its own as well.

No personal data is in `app.shows` (except who runs a show, which admins and that person see), `app.cert_lookups` and `app.grader_calls` (numbers of slabs, and how often we have asked a grader).

### On the phone

Whoever has the phone in their hand and can open it can read this. Nothing here is a cookie. When the app moves to another address, what it has kept at the old one stays on the phone, and a sign-out at the new one does not reach it (D46).

| What | How long | Read in |
| --- | --- | --- |
| The sign-in. The confirmed email address and phone number are a part of it | Until the sign-out | `apps/web/src/auth/session.ts`, `packages/providers/src/auth.ts` |
| Name, short name and shops of the person. Which shop was chosen, whether they buy or sell now, and other small choices, such as who may see a new card | Until the sign-out | `apps/web/src/kept.ts`, `apps/web/src/tidy.ts`, `apps/web/src/person.tsx`, `apps/web/src/screens/capture/ItemForm.tsx`, `apps/web/src/screens/capture/type-in.tsx`, `apps/web/src/screens/capture/scan.tsx` |
| For sellers a copy of what they have for sale, for the owner with what they have paid for it, and the names of buyers who have a card on hold | Until the sign-out | `apps/web/src/offline/copy.ts` |
| Messages that somebody has begun to write | Until they are sent, or the sign-out | `apps/web/src/screens/deals/conversation.tsx` |
| What was sent and has no clear answer yet, with its text. So that nothing goes out twice | It counts for an hour, and goes at the sign-out at the latest | `apps/web/src/api/unanswered.ts` |
| Which booths of a show somebody has seen, and which card they got there. For the last three shows. It goes nowhere, and we never hear of it (D79) | Until the sign-out | `apps/web/src/screens/show/marks.ts` |
| The address of this phone for news | Until the sign-out | `apps/web/src/offline/push.ts` |
| The email address or phone number that was typed at the sign-in, and what the person wanted to do, such as an offer | It counts for half an hour, and goes when somebody has signed in or the app looks for it again | `apps/web/src/auth/steps.ts` |
| Only for our team: a number made at random that belongs to a sign-in with Microsoft which has begun | It counts for ten minutes, and goes when they are back, open that page again or close the tab | `apps/web/src/auth/microsoft.ts` |
| The phone number or email address that somebody has begun to confirm after the sign-up | It counts for half an hour, and stays until it is confirmed there, or the sign-out | `apps/web/src/screens/people/ConfirmSheet.tsx` |
| Cards, photos and sales that wait until they can be sent | Photos until they are sent, cards and sales a day longer. What is not sent also stays after a sign-out, when the person wants that (Q95) | `apps/web/src/offline/store.ts`, `apps/web/src/offline/verdicts.ts`, `apps/web/src/leave.ts` |
| **[payments]** That somebody has gone to a page of Stripe, without its address | Until they are back, or the sign-out | `apps/web/src/screens/shop/stripe-pages.tsx` |
| The show that the phone is at, whether we have asked about news, and how wrong the clock is | No end. Nothing about a person | `apps/web/src/screens/browse/the-show.ts`, `apps/web/src/screens/people/PhoneNews.tsx`, `apps/web/src/api/clock.ts` |
| Only for our team, while they use the test world (D73): who of them it is, and which of the two test people they are now. What these two leave on the phone has names of its own, which begin with `testing-` | It counts for 12 hours. The next start of the app as oneself deletes all of it | `apps/web/src/world.ts`, `apps/web/src/start-testing.ts`, `apps/web/src/offline/room.ts` |
| The files of the app itself | Until the next versions replace them. No answer of the API is among them | `apps/web/src/server/service-worker.ts` |

A visit to the website alone, without the app, leaves nothing on the phone (`test/app/site-frame.spec.ts`).

### Who else gets data

We sell none.

| Kind of company | Name | What it gets |
| --- | --- | --- |
| Database, sign-in and photos | Supabase, in the region ______ | Everything in the tables above |
| Emails with the codes | ______ (Q76) | Email address and code |
| Text messages with the codes | ______ (Q76) | Phone number and code |
| Sign-in of our own team | Microsoft | That somebody of our team signs in, and when. Nothing about anybody else |
| Host of the services | ______ (Q16) | Everything that goes through them, and the logs |
| Backups | ______ (Q75) | Encrypted files, and never the password |
| Reports about mistakes | Sentry | See above |
| News on phones | Google, Apple, Mozilla or Microsoft, whichever made the browser | When a message goes to which phone. The text is encrypted, and has no name, card or amount in it |
| Our mail to the help address | ______ (Q91) | What people write to us. The software does not know of it |
| Payments **[payments]** | Stripe | Card, ID and bank account from the person themselves. From us the id of a buyer, and of a seller also the email address and the short name |
| Check against bots, when it is switched on (Q77) | Cloudflare | What their check collects in the browser at the sign-in |

Links to eBay and Fanatics Collect only open when somebody taps them. They get the words of the search, and not where the person came from (`packages/providers/src/ebay.ts`, `apps/web/src/screens/browse/SoldPrices.tsx`).

## B. The rules that the software has

### Today

- **Age:** nobody gets an account without a tick that they are 18 or older (`minimumAge` = 18). Nobody checks it.
- **Who may do what:** everybody can look without an account. Offers, messages and selling need a confirmed email address and a confirmed phone number (`apps/api/src/routes/offers.ts`, `apps/api/src/routes/messages.ts`, `apps/api/src/routes/seller.ts`). A code by text message only goes to numbers in the United States, once the service is set up like that (Q76).
- **Terms:** as soon as there is a text, the app asks everybody who signs up for a yes to it. Our server makes an account without one too, so somebody whose phone still has the app from before the text can get in without a yes, and is not told. With the new version of the app they and all people from before see a note until they say yes. Nothing is locked for them, and we do not know who has read the text (`apps/web/src/screens/people/welcome.tsx`, `apps/api/src/routes/me.ts`).
- **At a table the buyer pays the seller.** No money goes through us, and we take no fee. The app cannot take back such a sale (Q35).
- **Offers:** an offer at the table ends after 30 minutes (`windows.boothOfferMinutes` = 30). When the seller says yes, the card is on hold for 30 minutes (`windows.boothHoldMinutes` = 30). Either side can end that earlier, and the seller can sell the card to somebody else at the table (Q7). An offer holds nothing before the yes. It cannot be higher than the price. One person can have 25 open offers (`openOffersPerBuyer` = 25).
- **Selling:** a new card is only seen by the shop until the seller changes that. On the free plan 50 cards can be published at the same time (`plans.free.publishedItemLimit` = 50). An admin can give a shop a larger plan.
- **Collections:** whoever has confirmed an email address and a phone number can keep cards and show them to everybody, without a shop and without a price (`apps/api/src/routes/collections.ts`). Other people can make an offer for such a card, unless its owner has switched that off, for all cards or for one. The page where somebody shows their collection says so before. The owner has 48 hours to answer (`windows.collectionOfferMinutes` = 2880). When they say yes, the card is on hold for 7 days (`windows.collectionHoldMinutes` = 10080), and either side can end that earlier. The owner says when the buyer has the card, also later, as long as nobody else has it on hold. **The two agree by themselves how they pay and hand the card over.** We take no money and no fee for it and hold nothing, ask for no address, and cannot help when something goes wrong. The app says before the offer and before the yes that the money does not go through it. Nobody can open a problem as for an online sale. The other person and each of their messages can be reported at any time, and the card as long as the collection shows it: not any more once the owner has said that the buyer has it, or has hidden it (`apps/api/src/offers.ts`, `apps/web/src/screens/collection/CollectionOffer.tsx`).
- **We do not check cards.** The software never says that a card is real. It asks no grading company at the moment. It shows admins slabs with a number that appears twice.
- **Photos:** nothing checks who owns a photo. Somebody without an account can only write to us about it (`apps/api/src/routes/safety.ts`).
- **Names:** two short names that look the same cannot exist. A name cannot have words such as "official", "support" or "verified" (Q85).
- **Reports:** whoever has an account can report a card, a message, a person or a rating. 20 reports of one person can be open (`moderation.openReportsPerPerson` = 20). Nothing happens by itself. An admin can take a card or a rating down, warn somebody, or lock an account. The person reads the reason and a note, and can answer once. No admin can decide about their own account or their own deal. No time is set in which we have to look.
- **Whoever is locked out** cannot use the account, and their cards are not shown. Sales that still run go on.
- **Admins** are the people of our own company with an email address there, unless one of them has taken somebody off (D72). They type a second code every 12 hours (`moderation.secondFactorHours` = 12). Opening a report, a conversation or a problem is written down. Looking at a person, a card, the waitlist or the list of everybody with an account is not (D70).
- **Everybody can see** which seller stands at which table with which cards at what price.
- **How many people want a card and how many watch it** (D76): once a day we count who follows an item, and once an hour who has a card on their want list. We count only people with a confirmed email address and phone number, nobody of our own team, and not the shop itself. Everybody sees "12 people are watching" from 3 people on (`watchers.from` = 3), and "Wanted by 10+" from 10 people on, in steps. We never say who it is or what they would pay, and we keep only the numbers (`app.item_watchers`, `app.wanted_cards`) and no list. **But a shop can sometimes guess.** "12 people are watching" is exact, so from one day to the next it shows that a single person has come or gone. A shop that had one visitor on that day, or has written to one person, can think who it was. What somebody has followed or put on their want list before the app said that we count is never counted, because until then it said "Nobody sees your list" (`wanted.since` = 2026-12-30 and `watchers.since` = 2026-12-30, the day on which the app said so).
- **Length of texts:** a message has at most 2,000 characters (`messages.maxLength` = 2000).

### Only with payments **[payments]**

- **Buying from home:** the buyer saves a card at Stripe and makes an offer or a bid. **It is charged as soon as the seller says yes, without another question.** Both end after 48 hours (`windows.onlineOfferMinutes` = 2880, `windows.bidMinutes` = 2880). When the payment fails, the buyer has 24 hours to pay in another way (`windows.fixPaymentMinutes` = 1440).
- **Bids:** one person can have 25 open ones (`bids.openPerBuyer` = 25) for $10,000 in all (`bids.openCentsPerBuyer` = 1000000). Whoever does not pay twice in 30 days cannot bid for a while (`bids.unpaidLimit` = 2, `bids.unpaidDays` = 30).
- **We hold the money.** The seller gets it when the buyer has had 48 hours after the delivery to look at the card and has reported nothing (`windows.inspectionMinutes` = 2880). Stripe then pays it to their bank.
- **What it costs the seller:** 2.9% and 30 cents of all that the buyer pays (`processing.rateBps` = 290, `processing.fixedCents` = 30). On the free plan it is 4% of the price without shipping, if that is more (`plans.free.appFeeBps` = 400).
- **Sending:** the seller has 5 days (`windows.shipMinutes` = 7200). After that the buyer gets everything back. Only the buyer can say that a parcel has arrived. When nobody says anything, it counts as delivered after 14 days (`windows.deliveryMinutes` = 20160).
- **Problems:** the buyer can report a card that is damaged, fake or another one, within the same 48 hours, with a note and a photo. A parcel that did not come can be reported from day 7 on (`windows.notReceivedAfterMinutes` = 10080). There are no other returns. The seller has 3 days to answer (`windows.disputeAnswerMinutes` = 4320), and then an admin decides. A card that goes back has to be sent within 7 days (`windows.returnMinutes` = 10080). The buyer pays for that, also when the card was fake (Q54).
- **A case at the bank of the buyer** stops the money for the seller. When they had it already, we try to get it back from them (Q53). The terms have to allow that.
- **Ratings:** for 14 days after the sale (`windows.ratingMinutes` = 20160). Nobody can change one. Both show at the same time.
- **Everybody sees** the card, the grade, the day and the price with shipping of each completed sale online, without the seller. A buyer is "anonymous" until they want something else. Whoever watches closely can often find out who has sold it (Q67).
- **Plans:** $30 or $100 a month (`plans.seller.monthlyPriceCents` = 3000, `plans.team.monthlyPriceCents` = 10000), until the seller ends it. It then runs to the end of the month that was paid. When a payment fails, the plan stays for 14 days (`windows.planPastDueMinutes` = 20160). Whoever goes back to the free plan loses nothing that is published.
- **Sales tax:** the software does not calculate, collect or show any (Q12).

## C. What is missing

**The founder has to say:** name and address of the company, the names for the blanks above, and in which countries people may use the app.

**Questions for the lawyer:**

1. May people sign up in a pilot before there are terms and a privacy notice?
2. Is a tick with a link enough as a yes to the terms? How early do new terms have to be announced, and what happens to somebody who does not agree (Q94)? Today nothing happens. Do the terms count for somebody whose account has no yes (part B), and should our server refuse new accounts like that?
3. Nobody agrees to the privacy notice, the app only links to it. Is that right?
4. How long do we keep each thing in part A that has no end? Above all: sign-ins with their network addresses, people who asked for a code and never made an account, invited email addresses, messages, reports, addresses, and photos of problems (Q45, Q55).
5. How can somebody have their account deleted, or get a copy of their data (Q88)? For the answer: sales, offers, messages, ratings and problems belong to the other side too. The sign-in can be deleted by itself. The name, email address, phone number and addresses can be emptied, and the rest can stay without a name. The backups forget after 31 days. Stripe has to be asked on its own. None of this is built.
6. Which name and address have to stand on the website? Does it need a registered person for complaints about copied photos, and how fast do we have to act on these and on fakes?
7. May everybody see before a show at which table somebody stands with which cards (Q28)? Must the notice say so?
8. The whole photo of a card can show a home or a person. Is it enough that only the shop sees it, or the person whose collection it is in?
9. Who pays when a fake card goes back, and may it go back at all (Q54)? **[payments]**
10. Do the terms for sellers say that the price of each sale online is public (Q67), and that we can take money back from them (Q53)? **[payments]**
11. Which rules for marketplaces apply to us, such as the INFORM Consumers Act (Q68), sales tax and the rules for holding money of others (Q12)? **[payments]**
12. May the waitlist go online before there is a privacy notice? Is what stands next to the form enough for the one email that we want to write, and for a text message to those who typed a phone number (the rules for text messages in the United States ask for consent), and may an address or a number be on the list that nobody has confirmed? Is "18+ only" next to the form enough?
13. Is the tick for the age enough, and what do we do when we learn that somebody is younger?
14. Two people agree here on a card that one of them only shows in a collection, and pay each other outside the app (Q116). We take no money and no fee, and hold nothing. Is what the app says about that enough, and what else do we owe the two?
15. Admins see the email address and the phone number of everybody with an account and of everybody on the waitlist (D70), and everybody with an email address of our company can become one (D72). The notice about data has to say so. In which words, and is it right that we write down who downloads the list and not who looks at it?
16. We count how many people want a card and how many watch it, and show the number to everybody, never who (D76, part B). **Both are on since 2026-12-30, while only our own test people use the app. The notice about data has to say so before anybody else does.** Is it enough that we say it there and in the app, or does somebody need a way to follow a card, or to have it on their list, without being counted? The number of those who watch is exact, so a shop can sometimes guess who has come or gone on a day. Do we have to say that too, or show this number only in steps?
