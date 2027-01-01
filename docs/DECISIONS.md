# Decisions and open questions

## Open questions

These need an answer from a person. The column on the right says what we do until then.

Q1, Q2, Q35 and Q116 are answered: see D8, D9, D25 and D57.

### Needed before M2 (catalog and inventory)

| # | Question | Until answered |
| --- | --- | --- |
| Q3 | May we use the PSA lookup, and at what price? PSA seems to have changed it in 2026: each app needs approval, and new apps get about 25 free lookups a day, not 100 (AGENTS.md section 10). One developer reports that the terms forbid storing results or showing them to others. We could not read the agreement. Ask collectors-apis@collectors.com for the text, the price of higher limits, and written permission. The same company owns SGC | No lookups. Sellers scan or type the number and confirm the card. See D16 |
| Q4 | LIST-3 [Decided] lets every seller tease items. The plan table [Proposed] lists teasers under the $30 plan. Can free sellers tease? | Yes, because LIST-3 is decided |
| Q23 | The plan table [Proposed] lists "bulk scan" under the $30 plan. What is it, and can free sellers scan? | Every plan can scan and import without limit (LIST-1) |
| Q5 | Do teasers and "next show" items count toward the free limit of 50? | Yes. AGENTS.md section 6 says published means anything except private |
| Q17 | SELL-1 says that only the seller sees cost and profit. Does that include their staff? | No, only the owner |
| Q6 | Where does the card checklist database come from? (PRD section 11) | CSV import and manual entry, with a source on every record |
| Q25 | Which grading labels are pure white? The specification asks for white balance, and a label that is only almost white (ivory, pale blue) would shift the colours of the card. Someone has to look at real slabs, by grader and type of label | Colours stay as photographed |
| Q26 | A photo shows another certificate number than the item. May the item be published? A sticker of a shop can cause it too | Yes. The seller sees the flag `photo_differs`. Buyers see nothing of it yet |
| Q24 | TRUST-4 [Decided] also says "compare photos and flag duplicates". With the picture of the grader (needs Q3), or between listings, to find a photo that someone has copied? Who looks at the result, and when do we build it? | Certificate numbers that appear twice are flagged, and since M6 photos that show the number of a slab that someone else sells. An admin looks at both (D34). Pictures are not compared |
| Q20 | A seller has 12 of the same box. Is that 12 items, which also count 12 times toward the free limit? | Yes. In a spreadsheet the column "Quantity" makes that many items |
| Q21 | What happens to a slab whose number the grader has withdrawn, for example after a theft? | It is flagged for the seller. Nothing is blocked. Nobody sees this before lookups work (Q3) |
| Q22 | Some slabs have a second grade for the autograph (PSA 9, auto 10). Should buyers see it and bid on it? | It is not stored. The grade is that of the card |

### Needed before a pilot at a show (M3)

| # | Question | Until answered |
| --- | --- | --- |
| Q27 | Who may create a show, and who may put a seller at a table? The PRD only says that an organizer sets up a show and assigns booths. If anyone could create one, fake shows would appear. If only organizers could place sellers, no booth would exist until one uses the app | Admins create shows and can name an organizer for each. Sellers add themselves and their table, marked "not confirmed" until the show confirms it. A seller whom the show adds has to accept first |
| Q28 | May everyone see table numbers before the show begins? The National publishes them. CardShow hides them until the show, which helps against theft | Yes, as soon as the seller has a booth |
| Q29 | The prototype has "Booth 14 · Ships · Next show" on one item. May an item for the next show also be sold online? | No. Only live items are sold online, after the photo and the payout check (D15) |
| Q30 | What should "Recommended" put first? | With words: the best match. Then what someone can buy now, and what was listed last (D20) |
| Q31 | Which cards does the filter "Rookies" show? Beckett only counts the base card. Topps marks every card of a rookie in its lists | Every card that the maker or its list marks, also parallels and inserts. Not the first Bowman cards |
| Q32 | Someone had a card signed later, and a grader confirmed the signature. Is it under "Autographs"? | No. That belongs to one copy and not to the card, and would need a field of its own |
| Q33 | Should cards have a team? CollX and the lists of Topps have it. Without it "yankees judge" finds nothing | Not stored. Recommended soon after the pilot |
| Q34 | The prototype says "Verified seller". What may buyers read about the checks of a seller? | Only whether an item ships, which needs the payout check |

### Needed before M4 (offers and sales)

| # | Question | Until answered |
| --- | --- | --- |
| Q7 | An item is held for buyer A, and the seller sells it at the booth to buyer B. AGENTS.md section 6 allows it. Does A get a message, and does it count against the seller? | Allowed. A sees "sold to someone else" in their deals. Nothing is counted, but the reason is stored |
| Q41 | **How does someone learn of an offer that lasts 30 minutes?** No push, text message or email service has been chosen, and each costs money | Since M8 news also comes to phones that have allowed it (push, D43). It is free, and nobody has tried it on a real phone. Whether that is enough is Q92 |
| Q40 | The prototype has "Buy now", and the PRD does not. In the prototype it holds a card at once, so anyone could block a whole table for free | Not built. The button can send an offer at the full price, which the seller accepts. Online it can be instant in M5, when the money comes first |
| Q36 | May buyers make offers before a show begins, and pick the card up there? The PRD names that as a strength of CaseLink | No. They can write a message. A hold for days would need a rule for people who do not come |
| Q37 | Can a buyer offer more than the price, when several want the same card? | No. It protects against a typing mistake. The seller can raise the price |
| Q38 | May people make offers for teasers? | No, only write messages |
| Q42 | The buyer whose offer was accepted never comes. Should the offers that closed because of it come back? | No. The seller sees them and can write to these people |
| Q43 | The prototype has a third role, Manager, and lets staff sell at the asking price only | Two roles. Staff can accept offers and sell at any price. The owner sees on each offer and each sale who did it. Who ended a hold or blocked someone is only in the audit log |
| Q39 | Profit and loss is part of the $30 plan in PRD section 6, and profit by show of the $100 plan. SELL-1 gives both to every seller | As in the plan table since plans can be bought (M5). What a seller typed in, and their sales, stay open in every plan |
| Q44 | May people send phone numbers and links in messages? | Yes. Decide again before online payments start, because a sale outside the app has no fee and no protection |
| Q45 | Who reads reports, how fast, and how long do we keep messages and reports? | An admin, in the app (D34). Nothing is deleted. A lawyer has to name a period (with Q12) |
| Q46 | Do sellers need one price for several cards, and trades (a card plus cash)? Both are common at shows, and the PRD names neither | Neither. Each card is sold with its own price, also $0. Ask the pilot sellers |

### Needed before M5 is merged

AGENTS.md section 6 says that no other steps are allowed than those that it lists. A payment needs a few more. They are built, and **the founder has to agree before M5 is merged**.

| # | Question | Until answered |
| --- | --- | --- |
| Q48 | An item that was paid online but not sent: may it go back from `sold` to `available`, with all the money for the buyer? This happens when the seller cancels, or does not send it in time | Yes. Without it the money of the buyer would be stuck |
| Q47 | The seller sells a card at the table that is already paid online. Who gets it? | The cash sale stands, and the online buyer gets everything back (`sold` to `completed`). The app asks first, because a booth sale is final |
| Q49 | A bank can take money back months later. May a sale go from `sold`, `shipped`, `delivered` or `completed` to `refunded` then? | Yes, only when a bank or a person at Stripe did it |
| Q50 | A failed payment is an end in AGENTS.md. May the buyer try again for a while? | Yes, for 24 hours (Q8). Two more words for the money: `cancelling` and `refund_pending`, while we wait for Stripe |
| Q51 | TRUST-3 names damaged, fake and wrong cards. May a buyer also say that a parcel never came? | Yes, from day 7. Otherwise the seller would be paid for a parcel that never came. It is not a return, so TRUST-3 stays as decided |

### Needed before real money (after M5)

| # | Question | Until answered |
| --- | --- | --- |
| Q8 | The times that nobody has decided: 24 hours to fix a payment, 5 days to send a card, 14 days until it counts as delivered, 3 days to answer a dispute, 7 days to send a card back | These numbers. All are in `packages/config/src/business.ts` |
| Q52 | A paid sale is cancelled or never sent. Stripe keeps its fee: $145.30 on a $5,000 card. Who pays it? | We do, each time and without a limit. The reason is stored. Decide between: the seller pays it, a limit, or taking the money only when the card is sent |
| Q9 | The fee table covers card processing only. When the app sets its own prices, Stripe Connect also [charges the app](https://stripe.com/connect/pricing) $2 a month per active seller and 0.25% + 25¢ per payout. On a $10 sale by a free seller the app keeps nothing after processing, so it would lose about 27¢ plus the $2. Is that acceptable, is there a minimum price, or does the seller pay it? Confirm the rates with Stripe first | Fees as written in the PRD |
| Q10 | Fee rounding, and whether the 4% should apply to shipping (AGENTS.md section 7 asks for a human check). Without a limit a seller could ask $1 for a card and $99 for shipping | As in AGENTS.md: rounded to the cent, 4% on the item price only |
| Q11 | PAY-3 asks for a signature on "high-value cards". From what price? | Not set |
| Q12 | Sales tax and payment liability: who advises us? (PRD section 10) | Stripe test mode only |
| Q53 | A buyer gets the money back from their bank after the seller was paid. Who carries the loss, and who answers the bank? | We try to take it back from the seller for 30 days, and then it is our loss: $5,015 on a $5,000 card. A person answers in the Stripe Dashboard within 7 to 21 days. The terms with sellers have to allow it |
| Q54 | Who pays the postage when a card goes back, and does a fake go back to the seller? | The buyer pays it. The seller or an admin decides in each case. A lawyer should look at it, because a fake that goes back can be sold again |
| Q55 | How long do we keep addresses, tracking numbers and photos of disputes? | They are hidden once the sale is over, and not deleted. Banks take disputes for about 120 days |
| Q56 | Should Stripe pay sellers each day or each week? Every payout costs us 25 cents and 0.25% | Weekly, set in the Stripe Dashboard |
| Q57 | A part of the money went back by hand, for example $20 for a soft corner. What does the seller get? | When they are not paid yet: nothing until a person pays them by hand or gives back the rest. When they are paid already they keep all of it, and the part is our loss. The app has no refund of a part, and the RUNBOOK advises against it |
| Q58 | The $100 plan lists an "export", and there is none. Corporate lists several locations, access to the API and support: nothing of it is built, and only an admin can give that plan | The website names both as planned while it is coming soon, and neither when it is open. Do not sell the $100 plan with "export" before it exists |
| Q19 | A seller with staff goes back to a plan without staff logins. Do the staff lose access, and when? | They stay. New staff cannot be invited or join |

### Needed before M6 (market view)

| # | Question | Until answered |
| --- | --- | --- |
| Q13 | The card page shows comps to everyone, but the plan table lists comps under the $30 plan. Who sees them? | Everyone. The card page is [Decided], the plan table is only [Proposed], and the feed shows the same prices |
| Q14 | Which comps provider allows this use, and at what cost? (PRD section 11) | Our own online sales, and links to eBay and Fanatics Collect that a person opens. We take nothing from there. Nobody has read their terms in full: a person should, before launch |
| Q60 | May the public list of bids be up to an hour old, and may one person not have named and anonymous bids at the same time? | Yes to both. In a trial, someone who watched live bids could name 30 to 51% of the anonymous ones. With both rules it was none. Two settings |
| Q61 | When does a seller learn who an anonymous bidder is? | When they accept, and the app says so before someone bids. After two sales from bids in 30 days that the seller did not go through with, they cannot accept more |
| Q62 | How much may someone promise with open bids, and what happens to those who do not pay? | 25 bids and $10,000 in all. No new bid while a payment has failed, and none for up to 30 days after two unpaid purchases. It counts too when the seller ends the sale after the card was declined. It does not when the bank only wanted to ask the buyer, when the buyer paid at the table, or when their money came after all and went back |
| Q63 | The seller pays shipping on every bid, because bids can only be compared when all have the same terms. DEAL-4 [Decided] lets either side propose others. Is that respected? | Offers keep both ways. A bid has no shipping terms |
| Q64 | May people bid on cards without a slab, or on "PSA 9 or better"? | No. One exact grade, or a sealed box with a barcode. The app stores no condition for raw cards |
| Q65 | May a dealer bid on a card that they have published themselves? | No. It is the simplest way to push up one's own price. A setting |
| Q66 | Do buyers show in the feed by name or as anonymous when they have not chosen? | Anonymous. They can show their name on each sale |
| Q67 | Every completed online sale shows its price to everyone, without the seller. But a watcher can find the listing, and so the seller, of nearly each one. Do the terms for sellers say that? | It shows. The terms have to say it, before launch |
| Q68 | Does the INFORM Consumers Act apply to us? It asks marketplaces for checked bank, tax and contact data of sellers from 200 sales and $5,000 a year on. Whether cards count is for a lawyer (with Q12) | Nothing more is collected than Stripe does |
| Q69 | Should an admin be able to stop a paid sale when the card looks fake? | Not in the app. While the sale runs, the seller is not paid before an admin decides, and a person can refund it at Stripe. A sale that was completed before, 48 hours after the delivery, is paid: only a refund at Stripe stops that |
| Q70 | What are "advanced alerts" and "market trends" in the $100 plan? | Not built, like the export (Q58). Alerts are free for everyone, 500 wants each |
| Q71 | How long do people keep their news? AGENTS.md asks a person before anything is deleted | 90 days, a setting (`notifications.keepDays`). Offers, sales and messages stay. What we remember about cards that someone was told of goes after the same time, once the card is not for sale any more. When it is listed again after that, they are told again |
| Q73 | Should want lists and price alerts work for sealed boxes too? PRD section 2 names sealed wax as the best case for bids, and boxes can be bid on | No, only for cards. The founder's list asks for past sales of boxes now, so a box has a sales history (D63) |
| Q72 | Should followers of a show also hear when its hours or its hall change? | No, only of a new day and when it is cancelled. The sellers there hear the same |

### Needed before the app runs for real (M7)

| # | Question | What the code does until then |
| --- | --- | --- |
| Q16 | Where do the API, the worker and the web app run? The founder has chosen Render for the pilot (2026-12-28), later with a domain of our own. Left: whether the process that decodes photos can be locked in there, and whether the address of a caller comes as Render says. Both only show on a real server. A write asks the database up to 29 times, so all of it belongs in the region of the database | Everything for a test version at Render is ready (D51). The same images run on any other host for containers. `CLIENT_ADDRESS` has no default when deployed, so nothing starts before somebody has chosen it |
| Q74 | Which plan of Supabase for the pilot? Free is paused after 7 quiet days, has no backups, and its 1 GB holds the photos of about 1,150 slabs. Its database may have 500 MB: a market with 320,000 items and 21,000 people has 600 | Both work. Pro is recommended before the first real seller |
| Q75 | Where do the backups go, and which two people have their password? It should be another company than Supabase. Without the password nobody can read a backup | The script writes encrypted files to a place that must be named, and does not run without a password |
| Q76 | Which service sends the codes by text message and email, and how much may they cost a day? Every sign-in needs a code (Q89), and the mail that Supabase brings along sends 2 an hour | At most 1,000 emails and 300 text messages an hour, text messages only to US numbers. 300 visitors (Q79) can come in one hour, and some need two mails. A code by text message works for 5 minutes, because in a hall one minute is too short. A person sets the emails and the 5 minutes at Supabase by hand |
| Q77 | May the sign-in ask for a check against bots, such as Cloudflare Turnstile? Without one a single person can use up our emails of an hour, and then nobody at the show can sign in, or our text messages, and then nobody new can make an offer. It needs one more account | No. The app has the place for it, and two settings switch it on. Tried with a stand-in only. Recommended before the first show |
| Q78 | Who is called when the site is down at a show, and who may put a new version out? | The founder, as the only person |
| Q79 | How many people come to the first show, and how many shows are on one weekend in the first year? | 300 visitors and 40 sellers at the first one, 20 shows with 6,000 visitors on a weekend. All sizes and the load test follow from these numbers |
| Q80 | Which plan do sellers have while nobody can buy one? Someone with 200 slabs reaches the 50 of the free plan on the first morning | Free. An admin gives the $30 plan to those who need more |
| Q81 | How much may be lost in a crash, and how long do we keep backups? Losing only two minutes costs about $100 a month more at Supabase. What people have deleted stays in the backups for as long (with Q45, Q55) | One backup a day, one an hour on show days, kept for 30 days |
| Q82 | Are the limits right (D35)? Too low annoys good buyers, too high helps spam | 20 new conversations an hour and 60 a day, 60 offers an hour, 30 messages a minute, and more in `business.ts` |
| Q83 | Is a phone number alone enough to sign in? Whoever gets the number of someone else then has the account, and Supabase has no switch against it | Yes, AGENTS.md section 4 names sign-in by email and phone |
| Q84 | How often do admins type their code? | Every 12 hours |
| Q85 | Which words may nobody have in their name? The name of the product is missing until it exists (Q15) | admin, administrator, moderator, official, staff, support, help desk, verified, stripe, paypal. "Official Rookies" is refused too |
| Q86 | When payments come, are the items from before sold online too? | No. They stay for the booth until the seller switches shipping on. Nobody has asked these sellers, and online listings need photos (LIST-5) |
| Q87 | May the worker run on a host that cannot lock the photo process in? | Yes, with a report at each start. Otherwise there would be no photos at all |
| Q88 | How does someone delete their account? Some state laws give people that right, but sales and disputes point to the person. A question for the lawyer, with Q45 and Q55 | Only by hand. The app has no way |

### Needed before people use the app (M8)

| # | Question | What the app does until then |
| --- | --- | --- |
| Q89 | May people sign in with a code only, without a password? Nothing to forget and four screens less, but each sign-in needs a mail in the hall | Yes. A code by email first, by text message second. Admins also type the code of their authenticator app |
| Q90 | Which address (domain) does the app get, and can the host send one part of it to the API? Printed QR codes and installed apps keep the address that they were made with (with Q15, Q16) | A setting. One address for both is recommended, two also work and are slower. An address that we had before leads to the present one as long as it stays switched on (D46) |
| Q91 | Which address do people write to for help? A full free plan, a new email address, deleting an account and blocked payouts all end there | A setting. The app does not start in production without it |
| Q92 | Is news on the phone (push) enough for an offer that lasts 30 minutes, or do text messages come on top (with Q41)? On an iPhone push only works from the home screen | Push only. It is free. While the show of a seller is on, the page Deals says when this phone stays silent |
| Q93 | Who tries the app with real phones and real slabs before the first show? It takes about four hours. Camera, reading of codes, storage and push were only tried in a browser on a computer, with drawn slabs | Everything has a second way: type the number, the phone's own camera, a photo from the library |
| Q94 | What do people agree to when they sign up, before a lawyer has written the terms (with Q12)? | Only that they are 18 or older. As soon as there is a text (D49), the app shows a second box that asks for a yes, and we keep which text it was and when |
| Q95 | Somebody signs out while sales or new cards wait on the phone. Do they stay there? Deleting them loses a sale, and the card would be sold twice. Keeping them leaves prices, and what a new card has cost, on a phone that others use | They stay, after a question, and are sent only when the same person signs in there |
| Q96 | May the phone of the owner keep what each card has cost? Sellers need it when somebody bargains and there is no Wi-Fi | Yes, only for the owner, never in a list, behind a tap, and deleted at the sign-out, except for new cards that are not sent yet (Q95) |
| Q97 | How does each slab get the name of its card, as long as there is no grader (Q3) and no checklist (Q6)? 100 slabs are scanned in ten minutes and then need about an hour to be named | By hand, one after the other, with a search and "Same card as the last one", or with a spreadsheet |
| Q98 | Is it right that a sale takes two taps, and that a new card is seen only by its seller at first? The PRD speaks of one tap, but a sale is final (Q35). The prototype starts with "Live online", and LIST-2 says private | Yes to both |
| Q99 | How long does somebody stay signed in? Shorter is safer, but sellers would wait for a code on the morning of a show | Without an end. "Sign out on all my phones" ends it everywhere |
| Q100 | Does the app get a project of its own at Sentry for its errors? Otherwise nobody learns that a page is broken on a certain phone. It is free at first | A setting that production asks for. The app sends only facts about the code, never a text, a name or an address |
| Q101 | May somebody leave a team by themselves? Today they have to ask the owner, and until then they get the news of the shop. A button for it needs a new route | No. Only the owner can take them out, on the page Team |
| Q102 | Should one caller have only so many answers that they have not read yet? Today the limit is for all together (D35) | No. A host whose proxy takes in a whole answer first probably hides it. Not tried |
| Q103 | Bulk scan and comps are in the founder's $30 plan, and everybody has them for free. Do they become paid when the plans start, or does the list change? | The software stays as it is. The website shows the list as planned prices while it is coming soon, and what the software does when it is open |
| Q104 | When may search engines come (with Q15, Q90)? A wrong name or address stays in an index for a long time | Not yet. Every page asks them to leave it out until somebody sets `SEARCH_ENGINES=on` |
| Q105 | May the shop of a seller, and at which table they stand, be found in a search engine? It would say in public where somebody is with valuable cards. Many sellers may want it: then it should be their own switch | No. The page of a show only says how many tables there are, and the names come with the app |
| Q106 | May a single copy be found in a search engine, and may the preview of a sent link show its price? A copy lives for days, its page has the number of the slab, and a chat keeps the old price | No to both. The page of the card with all its copies can be found |
| Q107 | May the home page show cards of sellers whom nobody has checked? A bad photo weighs more there than far down in a list | Yes. Cards at a confirmed table come first, and two of one seller while others have some. An admin can take a card down |
| Q108 | Does sales tax come on top of $30 and $100 a month (with Q9, Q12)? A public price has to be what somebody pays | The prices stand there without a word about tax |
| Q109 | For the lawyer: may the waitlist go online before there is a privacy notice, and may an address or a phone number be on it that nobody has confirmed? A mail to confirm would need a mail service. Is the sentence next to the form enough consent for a text message (D69)? | The form is built and not online. It says what we keep, why and for how long, and nobody confirms anything |
| Q110 | How long may an email stay on the waitlist, and who may download the list? When the app opens later than in a year, the first people are gone before they hear of it | 365 days from the first time. Every admin with a second factor, and each download is in the history |
| Q111 | For the lawyer: should our server refuse a new account without a yes to the terms? | No. The app asks, and an account without a yes sees the note (D49) |
| Q112 | Should the search leave out sellers whom somebody has blocked? They may expect that | No. Blocked sellers are left out of news and wants, and stand in every list of cards (D33) |
| Q113 | The pictures show six cards: Mickey Mantle, Bryce Young, LeBron James, James Harden, Rui Hachimura, and one of Kobe Bryant and Michael Jordan. The founder has confirmed on 2026-12-29 that all six cards and all photos are theirs. **Who has rights to what is on them?** The names and faces of seven players, four of them players of today. Kobe Bryant and Michael Jordan also with their signatures, and Mickey Mantle with a printed one. Kobe Bryant and Mickey Mantle have died. The photos and drawings on the cards, and the logos of the teams, the leagues, the makers of the cards and the grader. On the card of Bryant and Jordan the logo of the NBA is on two large patches. The lawyer may also ask how the photos were made, because they look more like scans than like photos of a phone. Two pictures of the app also name Topps, Donruss and PSA in our own letters, next to a price. Nobody has looked. | They are on the website, and the foot says that no player, team or company on a card or its label is a partner of ours. Before the website goes online a lawyer looks at this |
| Q114 | Does something that is still made up in our pictures belong to somebody by chance? No player, team or set is made up any more. Left are the shop Second Row Cards, the Lakeport Card Show and the buyer Marta K. Nobody has looked them up | They stay, and the foot says that shops, shows and buyers are made up |
| Q115 | May companies that train AI read the public pages? robots.txt is only a request, and the public API is open to them too | They are treated like every other robot |

### Any time

| # | Question |
| --- | --- |
| Q15 | Budget, team size, launch date (PRD section 11). The name is Dealt Cards (founder, 2026-12-28). Is it free to use as a name and as a domain? Nobody has looked |
| Q59 | TRUST-5 asks for more than ratings: response time and no-show history. Neither is built. In which milestone, or not at all? A no-show is a hold that nobody picked up, and the seller can end one too, so it needs a rule for who is to blame |
| Q18 | Must admins sign in with a second factor? Supabase supports it. Built as yes, outside a developer's machine (D34) |

## Gaps in the data model

AGENTS.md section 5 needs these additions to meet its own rules. The Data agent makes them in the milestone shown, unless someone objects.

| Milestone | Gap | Addition |
| --- | --- | --- |
| M1 | D9 and the Admin area need admins, but no table says who is one | `users.is_admin`, set directly in the database at first |
| M1 | Section 9 has staff invites, but `seller_members` needs a user who already exists | A `seller_invites` table |
| M2 | A certificate check must be cached and recorded as "cert found" (section 10), but no table holds the result | `cert_lookups`, one row per grader and certificate number, and `grader_calls` for the daily limit |
| M2 | CAT-3 does not tell all cards apart (D14) | `sport` and `insert_name` on `cards`, and `sport` on `sealed_products` |
| M2 | CAT-4 uses the code on the back of Topps cards as a hint, but no column holds it | `cards.maker_code` |
| M2 | Photos are checked and made by a worker (docs/SLAB_CAPTURE.md) | Status, corners, settings, checks and the confirmed number on `item_photos` |
| M2 | What a seller typed in must not show others what they own (D14) | `seller_id` on `cards` and `sealed_products` |
| M2 | A file that is sent twice must not double an inventory | An `item_imports` table |
| M2 | Ground rule 4 wants a currency code with every amount. No table has one | `currency` on tables with money, `USD` only |
| M3 | A list of everything that is for sale has to be fast, and must never contain a private item (D20) | A `listings` table, `search_words` on cards and boxes, and `first_listed_at` on items |
| M3 | The prototype has filters for autographs and rookies, but nothing stores them | `is_autograph` and `is_rookie` on `cards` |
| M3 | A show has other hours each day, and moves or is cancelled. Times in UTC need the time zone of the show (D22) | City, region, time zone, days, website, cancellation and version on `shows` |
| M3 | A seller can say that they are at a show before the show confirms it (Q27) | `status` and `show_agrees` on `booths` |
| M4 | An offer does not say who made it, so a counteroffer has no author and people could accept their own (D23) | `made_by` on `offers` |
| M4 | Staff can sell at any price, and the owner has to see who did it (Q43) | `seller_user_id` on `offers`, `sold_by` on `sales` |
| M4 | "Expired" does not say why, and a buyer would think that they were ignored | `expired_because` on `offers`, `release_reason` on `reservations` |
| M4 | An item can become private or another card while people talk about it (D24) | `item_title` on `offers`, `about` on `threads` |
| M4 | `source_type` and `source_id` on `reservations` can point to nothing | `offer_id`. An accepted bid is an offer too (D31) |
| M4 | The fee depends on the shipping amount when the buyer pays it (section 7), but it is not stored | `shipping_cents` on `offers`, and on `sales` in M5 |
| M4 | A phone sells while it is offline, and at a show (D25) | `sold_at` and `show_id` on `sales` |
| M4 | An expense has no date | `spent_on` on `expenses` |
| M4 | `thread_type` "item" would put all buyers of a card into one conversation (D26) | `threads`, in place of `thread_type` on `messages` |
| M5 | An accepted online offer is charged like a bid, but only `bids` stores a payment method | `offers.payment_method_ref` |
| M5 | A sale waits for many things before it is over, and its money can still be on the way (D28) | `state`, `due_at`, `ended_because` and `payment_problem` on `sales` |
| M5 | Money moves up to four times for one sale, and an answer of Stripe can get lost (D27) | `money_moves` |
| M5 | A bank can take the money back, whatever we decided | `chargebacks` |
| M5 | A parcel needs an address, and it changes when someone moves | `addresses`, whose rows never change, and `ship_to_id` on `sales` |
| M5 | A card can come back, and a tracking number can be wrong | `direction` and `replaced_at` on `shipments` |
| M5 | The plan of a seller follows from what they pay, or from an admin (D30) | `subscriptions`, `granted_plan` and `billing_customer_id` |
| M6 | DEAL-3 lets buyers appear anonymous in the sales feed, but only `bids` stores that choice | `is_anonymous` on `sales`. An offer needs none: nobody sees offers |
| M6 | A bid can be for a sealed box too, which are the best case for bids (PRD section 2) | `sealed_product_id` on `bids` |
| M6 | Everyone sees bids as they were at the last full hour (D31) | `ended_at` and `told_at` on `bids` |
| M6 | An accepted bid becomes an offer (D31) | `bid_id` on `offers`, and not on `reservations` |
| M6 | `price_alerts` is a want with a price, so one table does both (SELL-2) | `max_price_cents` on `want_items`, and `want_matches` for what someone was told |
| M6 | `comps` is only for a licensed source. There is none (Q14) | No table yet. Our own sales come from the view `public_sales` |
| M6 | Nothing tells people what has happened | `notifications` |
| M6 | An admin takes something down, and the person must be able to answer | `notices`, `removed_at` on `items`, and `decision`, `decided_by` and `notice_id` on `reports` |
| M6 | A follow that goes with its item tells that the item was deleted (D33) | No foreign key on `follows.item_id`, and `item_seller_id` on `follows` for the rule about blocks |
| M6 | Two cards in the catalog can be the same | `card_joins`, so that old links still find the card, and old names when they were a mistake |
| M8 | News only reaches a phone whose address we know (D43) | `push_devices` |

## Decisions

### D1. Stack: as proposed in AGENTS.md section 4 (2026-12-25)

These parts were left open or changed.

| Part | Choice | Why |
| --- | --- | --- |
| Node | 26, the active LTS | Runs the TypeScript of the API and the worker directly. No build step, and the code that is tested is the code that runs. Only the app is built (D46) |
| Packages | npm workspaces | Comes with Node, so a fresh clone needs nothing else |
| Lint | oxlint with type-aware rules | We need the rules that catch a forgotten `await`. typescript-eslint does not support TypeScript 7 yet. Upgrade `oxlint` and `oxlint-tsgolint` together |
| Format | oxfmt | Same project as the linter |
| Drizzle | 0.45 | The latest stable version. 1.0 is a release candidate |
| Fastify | 5 | Same. 6.0 is a release candidate |

### D2. Two packages more than the layout in AGENTS.md (2026-12-25)

`packages/config` and `packages/observability`. The API and the worker both need them, and `packages/domain` must stay pure. Later came `packages/payments` (D27) and `packages/slab` (D44).

### D3. Tables live in the schema `app`, not in `public` (2026-12-25)

Supabase serves tables in `public` through its own HTTP API unless Row Level Security is set up on each. That would bypass the authorization in our API (ground rule 7). Also turn that API off in the Supabase project when it is created.

### D4. Local development uses plain Postgres 17 (2026-12-25)

The same major version as Supabase. Since M1, `compose.yaml` also runs the Supabase Auth server itself, in the same database. The Supabase CLI would add a second Postgres and a gateway. `scripts/gateway.mjs` does the two things that the app needs of one: a page may use the photo storage, and the sign-in server gets the texts of our mails. Tests use a stand-in that signs real tokens, and `npm run auth:check` compares it with the real server.

The signing key in `compose.yaml` is public on purpose. It only signs for `http://127.0.0.1`, and staging and production refuse that address.

### D5. Error messages are left out of logs and error reports (2026-12-25)

Outside development. Database errors quote the values of a query, such as an address, and ground rule 8 forbids logging those. We keep the type, code, table, stack trace and request id. The list of what may pass is in `packages/domain/src/safe-message.ts`, and the app uses the same one.

### D6. Migrations are a separate step, under a lock (2026-12-25)

`npm run db:migrate` updates our tables and the job queues. The API and the worker never change the database structure, so they can run without the right to.

### D7. Jobs can run twice (2026-12-25)

pg-boss repeats a job after a crash or a lost connection. Every handler must check the state in the database first, and calls to Stripe need an idempotency key.

### D8. Everyone confirms at sign-up that they are 18 or older (founder, 2026-12-25)

Buyers and sellers alike, as part of creating the account. The PRD (DEAL-10) asked this only for offers, bids and messages. We ask for a confirmation, not a date of birth. The minimum age is a setting, and each account stores when it was confirmed and for which age, so `users` gets those two columns instead of `is_adult`. Without the confirmation there is no account, and nothing but creating one works. 18 is also the age that Stripe [requires](https://support.stripe.com/questions/age-requirement-to-create-a-stripe-account) for most accounts that receive payouts.

### D9. The rules for the trusted level are settings (founder, 2026-12-25)

The founder decides later how a seller earns level 3 and loses it. Until then an admin grants the level by hand, to people who are on level 2. The setting is `trustedLevel` in `packages/config/src/business.ts`. It has one rule so far, a number of completed sales (TRUST-2), and it is off. More rules can be added there. Sales are counted from M5 on.

### D10. How we use Supabase Auth (2026-12-25)

People sign up and sign in with Supabase directly. Then `POST /v1/me` creates their account with us, which AGENTS.md section 9 does not list. We check each token ourselves and trust it for one thing only: who it is. Whether an email address or phone number is confirmed we ask Supabase, because the token does not prove it. Our own database decides on every request whether the account is active and what it may do.

`users.id` is the id in Supabase, without a foreign key. A foreign key would stop Supabase from deleting a user, or delete an account that sales and disputes point to.

**`POST /v1/me/sign-out` ends every sign-in of a person at once.** The API tells Supabase first, and then writes the time to `users.signed_out_at`. From then on it refuses each token whose sign-in began before that time (`amr`, which a renewed token keeps). So a lost phone is out with its next request, and not when its token ends. Such a refusal says `signed_out` in its details, and no other 401 does. Only then does the app forget the sign-in (D41). The route needs an account, because nothing else could keep the time, and it also works for somebody who is locked out. Within ten seconds around that time it asks Supabase about the session, because a token only has whole seconds and two clocks can differ. When Supabase does not answer, nothing is written, and the person reads that it did not work. When Supabase says that the session of this phone is over, that says nothing about the others, so the time is written all the same. **Known limits:** a phone without a connection keeps its copy until it has one. Whoever signs in again within those ten seconds is asked about at Supabase with each request until their next token, for up to an hour.

### D11. Who may do what (2026-12-25)

- Every route under `/v1` names who may use it. The API does not start when a route inside `v1Routes` (`apps/api/src/app.ts`) does not. A route registered anywhere else skips this check and the sign-in, and only `apps/api/test/permissions.test.ts` notices it: that tries each route as each kind of caller, and fails when a route is missing there.
- `/v1/seller` is always the seller account that you own. Each person can own one. Opening and managing it needs level 1. Staff cannot manage staff, invites or payouts.
- Staff of a suspended seller cannot act for that seller.
- An admin cannot change their own account.

### D12. Staff invites are not sent by the app (2026-12-25)

No email service has been chosen. The owner enters an email address and tells the person. Whoever confirms that address, and a phone number (level 1), sees the invite in the app and accepts it. So there is no secret link that can leak. An invite lasts 7 days (a setting). Removing someone from the staff also takes back the open invites to their address.

### D13. A handle cannot be changed (2026-12-25)

Otherwise someone could take over the handle that a trusted seller gave up. We can allow it later, with a rule for old handles.

### D14. A card is also told apart by its sport and insert (2026-12-25)

CAT-3 names brand, year, set, number, variation and parallel. 2026 Topps #AK-1 is a basketball card and a football card, and one number can appear in several inserts of a set. With sport and insert added, 15,710 numbered rows of official Topps checklists had no two cards with the same identity.

- Spelling does not matter: capitals, accents, dashes, plurals, and a set name that repeats the year and brand. Words such as "Wave" in the name of a parallel always do. The rule is `cardIdentityKey` in `packages/domain`. A change to it needs a migration.
- We never guess. When a number exists with another player, the seller is asked. A grade with a word that we do not know is refused, because "AUTHENTIC AUTO 10" is not a 10.
- What a seller types in, card or box, is only for that seller. As long as it was never published, nobody can find out by trying whether someone else has it. It moves to the catalog for everyone with the first item that is published. If the catalog has another player, or a box with another name, under the number by then, the seller is asked.
- What no item uses any more is forgotten, so a mistake does not keep a number taken. A large import that meets such cards of the catalog holds up publishing for about a second.
- A known limit: once a typed card or box was published, anyone who types its number with another player or name can notice that someone still has it, also in a private inventory. Not who. When an admin corrects such a card, whoever looks for it can notice the same.
- A seller can correct what they typed in, until someone else uses it. After that an admin can correct a card (D34), and a person with access to the database a box.
- A checklist that an admin imports always gets the number. A card that a seller had typed in with another player stays next to it, because maybe the number was wrong and not the name. When the list had the wrong number, an admin corrects its card and then confirms the typed one, which gets the number back. When only the player was wrong, the corrected card and the typed one are the same, so confirming answers `same_card`, and the admin joins the two. **Known limit:** until then nobody finds the typed one by its name, and the next person who types it is asked about the other player, or gets a second card once the number is free.

### D15. Rules for items (2026-12-25)

- A new item is always private. Publishing is a step of its own (LIST-2).
- The plan limit counts items that are published and not sold yet. Otherwise a free seller could sell 50 items in a lifetime.
- `live` together with "ships" means that it is sold online. That needs a photo of the front (LIST-5) and a seller on level 2 (TRUST-2). Nobody can reach level 2 before Stripe is connected in M5. Until then items can be teased, kept for the next show, or be live for the booth only.
- Staff can do everything with items, except see or set what they cost (Q17).
- Someone who belongs to several sellers has to name one in each request.
- A scanned slab can be saved with its number alone. It needs a card and a grade before it is published.
- Two items with the same certificate are flagged, not blocked. The flag never reveals a private item of someone else.
- A phone that was offline can send a new item twice, with an id of its own. We make our own id from it, so the same id from someone else tells nothing.

### D16. Certificates (2026-12-25)

There is an interface for graders, a job that checks certificates in the inventory, a store for the answers and a daily limit, but no grader is connected (Q3). The store only takes answers of a grader that has allowed it in writing, and none has (D62). When one does, the job starts with everything that is already in the inventory. We never open a scanned link, and "found" never means "authentic" (TRUST-4).

Before a grader is connected: an item shows a stored answer at once. So a seller who saves a number learns whether someone else has had it checked. That needs a delay, or a check of its own for each seller.

### D17. Import from CSV only, all rows or none (2026-12-25)

Excel files are refused with advice, because the libraries that read them have known security holes or can be made to use gigabytes of memory. A file with a mistake imports nothing and names each wrong cell, so the seller can correct it and send it again. The same file twice needs a confirmation. The columns of CollX work. A file of Card Ladder has no brand, so the seller has to add that column. A cell that could mean two things is refused: a wrong price is worse than no import. Checklists for the catalog go through the same reader, by an admin. We must have the right to use such a list (Q6).

### D18. Photos (2026-12-25)

- The phone uploads straight to Supabase Storage, through a link for one file. Our secret key stays on the server.
- The bucket is private. Everyone sees photos through links that work for an hour, because an item can become private again. The specification asks for public files that are cached for a year.
- Nobody sees an upload before a worker has checked it. The worker makes new files from bare pixels, so nothing else in the upload survives, such as where it was taken.
- It decodes each photo in a process of its own. A crash or a file that is made to be slow stops that photo and nothing else. Since M7 this process is also locked in, on a host that can do it (D37, Q87).
- HEIC is refused. The app asks the phone for JPEG, and an iPhone then changes its own photos by itself. A HEIC file that comes all the same gets a sentence and is not sent.
- sharp needs updates soon after they appear: in 2026 its decoders had three serious holes.

### D19. Studio pictures of slabs (2026-12-25)

`docs/SLAB_CAPTURE.md` is the specification of the founder. M2 has its server part (steps 2 to 7). The camera, the hints, dragging corners and making the photo smaller on the phone (step 1 and the loupe of step 2) are part of the app (D44).

**How it works.** The front and back of an item with a grader get a studio picture. Boxes and other photos stay as they are, and since D52 a card without a case gets one too. The worker finds the four corners, straightens the slab, puts it on the backdrop and reads its codes. It is our own TypeScript with `sharp`, and `zxing-wasm` for the codes. No Python, no neural model and nothing from the internet at run time.

- **Not sure means no picture.** With a stack, a sleeve or a showcase the wrong lines can look like a slab. Then the whole photo shows, and the app has to ask for the corners. In tests on 868 generated photos, many of them such hard cases, 332 slabs were accepted. One of them was wrong: it lay in a tray with round corners.
- **A box can pass for a slab.** In the same tests 3 sealed boxes were accepted, because they have the shape of one. A box has no grader, so it only matters when a seller takes the photo of a box for a slab. They see the picture before they publish.
- **Whoever sets the corners says which way is up.** The first corner is the top left of the slab. After that only a link in a code on the label can turn it, because a sticker of the seller can have the same number. So the app has a button to turn the slab.
- **The number is compared, not read by OCR.** OCR gave a wrong number that looked right in 8.6% of hard cases. The codes on each side are compared with the item. A person can confirm a number that we cannot read, but never one that differs. A match on one side says nothing about the photo of the other side.
- **Only warnings.** Blur, glare and a small slab give a warning. Nothing is refused, because the limits come from generated photos.

**Where it differs from the specification, and why:**

| Specification | What we do |
| --- | --- |
| Numbers and signatures stay "100% bit-faithful" | Only the kept original is unchanged, apart from its metadata. A picture that is straightened and compressed cannot be. No pixels are drawn or generated |
| Contrast (CLAHE), softer highlights, front and back matched | Left out. Each made the colours measurably worse, also in neutral light. D56 has one even correction in its place |
| White balance | A small one since D56, only when the greys of the card show the colour of the lamp |
| A soft reflection over the slab (optional) | Left out. It adds light to a surface that buyers judge |
| Alpha matting with a neural model | A rounded edge that is measured in the photo. It was better and much faster |
| A clear rim without the colour of the table | Only the outer few pixels. The table shows through clear plastic, and removing it would invent pixels. The app should suggest a plain sheet under the slab |
| White JPEG for other marketplaces, made on demand | On demand, with a button on the page of an own card. It is kept for 3 hours at most (D60) |
| Originals move to cheap storage after 30 days | Supabase Storage has no such tier. Both sides together take 3.4 MB at most |
| 2.5 seconds, and 0.3 seconds after dragging a corner | About 1 to 2 seconds for a side, and the worker does two at a time. New corners take 2 to 3 seconds on the server, so the app has to draw the first preview itself (M8) |

**Before launch:** try about 50 real photos for each grader, also stacks, sleeves and showcases. Everything here was measured on generated photos.

### D20. Search (2026-12-25)

Three designs were built and measured on 100,000 listings among 500,000 items. We took the one with a table of its own.

- **`listings` has a row for each item that everyone may see.** Triggers in the migration keep it right, whoever changes an item or a card. A private item is never in it. Each page also checks the real item again, so a mistake in a trigger could not show a private one.
- **Not copied on purpose:** whether a seller is suspended, their level, and which show is their next one. Every search checks these, so a change works at once and needs no locks.
- **Lock order for M4 to M6:** item, then card or box, then listings. The triggers do the last two.
- **The page is found in two steps.** First along the index of the order, for a limited number of rows. When that does not fill the page, all matches come from the text index. The plain query was up to 20 times slower for harmless words such as "panini bowman".
- **The words are made in TypeScript** (`packages/domain/src/search-words.ts`) and stored with the card. A change of the rules needs a migration that writes them again.
- **Every word has to match, and none is left out quietly.** Capitals, accents, dashes and `#` do not matter. "psa 10" is a grade, "us175" a card number, "/99" a print run. 120 searches that collectors really type are a test.
- **A typing mistake is corrected only when nothing was found**, only with words that public listings have, and the answer says so. Never a number. The list of words is up to 10 minutes old, so a correction can still name a word of a listing that was just taken down.
- **Only the last word may be unfinished, and only from three letters on.** With two, "bo" would find Bowman and Bobby. So the app advises whole words when nothing fits. "steph curry" is still found, because nobody is called Steph. "alex ovechkin" finds nothing once another card has a player called Alex.
- **No Postgres extension.** AGENTS.md section 4 names `pg_trgm`. Whole words, unfinished last words and our own correction did the same without it.
- **"Newest" is the first time that an item was published.** Taking it down and up again does not bring it to the top.
- With words, the listing with the fewest words that nobody asked for comes first: "gold refractor" gives Gold Refractor before Gold Wave Refractor.
- Measure again before 500,000 listings.

### D21. What everyone sees of an item (2026-12-25)

- Never: cost, private items or how many there are, the id of the seller or owner, contact details, the plan, a flag such as `duplicate_cert`, when it was added, or the photo before it was straightened. A test puts values that are easy to find into every other column and searches all public answers for them.
- A seller is their handle and display name. A suspended seller, a private item and an unknown one look the same.
- **A teaser never tells its price**, nor that it has one: it says "Coming soon", as in the prototype. A price filter and the order by price treat it like "Ask me". The prototype itself gives the price away in five places, for example in the order. The app does not (D45).
- "Ships" is only true for a live item whose seller has passed the payout check now.
- The certificate number is on the page of one item only. A list would hand out thousands of real numbers for fakes.
- How long an item has been listed is not shown, because buyers would use it to push the price down. The mark for the next page contains the time, for anyone who looks for it.

### D22. Shows and booths (2026-12-25)

- **Local time goes in, UTC is stored**, with an IANA zone such as America/Chicago. Only Node calculates with zones, because Postgres knows other names. Times that do not exist or exist twice when the clock changes are refused.
- **A booth is invited, claimed, confirmed or refused.** Everyone sees claimed and confirmed ones. The view `public_booths` is the only place that decides it.
- **When a show moves to other days, it asks its sellers again.** Nobody is announced for a day that they did not agree to. So a seller who joins or accepts sends the dates that their page shows.
- A confirmed table cannot be claimed by someone else. Only the show can put two sellers at one table. "214-216" is three tables.
- **Which show is the next one is worked out when someone looks.** No job changes items. It is the first one of the seller that is not over. When two overlap, the item is at both, and the app has to say "ask the seller". Without a show the item says "date not known yet".
- A show that is cancelled or over cannot be changed, also not by an admin. Shows are never deleted, because sales will point to them.
- An organizer has rights for one show. They see no private items, costs or contact details.

### D23. Offers and holds (2026-12-26)

- **Everything about a deal starts with the lock of its item** (`lockItems` in `packages/db/src/deals.ts`). Offers have no lock of their own. When someone locks an offer first, two people who accept at the same moment wait for each other: in a test 236 of 250 requests ended in a deadlock.
- **The clock ends an offer and a hold, and not a job.** Whoever reads asks `offerStatus`, `isHeld` and `saleStateNow`. Whoever locks the item writes down what is over. A job each minute does the same for the rest, and nothing depends on it.
- An offer is a row that never changes its terms. A counteroffer closes it and is a new row with a full new time (`made_by`, `parent_offer_id`). Only the other side can accept, counter or decline, and only the side that made it can withdraw it.
- **An open offer holds nothing.** An accepted one holds the item. It closes all other offers for the item, and they stay closed when the hold ends.
- One open offer per buyer and item, and at most `openOffersPerBuyer` in all.
- **In-person offers are possible while a show is on** at which everyone can see the item at the booth, and hold for 30 minutes. Before the show people can write (Q36). An online offer is for an item that is live and ships, of a seller with level 2. Until M5 nobody has it.
- The hold of an online offer has no end. In M5 the payment decides, and until then either side can end it.
- An offer cannot be higher than the price (Q37). A teaser takes no offers (Q38), because it does not even say whether it has a price.
- **An offer closes when it does not fit any more**: the item is taken down or becomes a teaser, is another card or slab, does not ship any more, or costs less than the offer. A higher price closes nothing. The app says so before a card is taken down, becomes "Coming soon" or is not sold online any more, with the number of people who have an open offer. A lower price needs no question. **Known limit:** the offers for a card that gets another name end as well, and the app does not say that before.
- Several copies of one card share its text. Correcting it through one copy closes the offers for all of them, also when it only repairs a typing mistake: the code cannot tell "Truot" from another player. Capitals and accents close nothing.
- An item with an offer cannot be deleted, only taken down. The buyer must still find what they offered.
- Holds and offers never change `items.version`, so a seller can keep editing a cost.
- A counteroffer names all its terms again. Without a word about shipping, the seller pays it (DEAL-4).
- `GET /deals` has the negotiations: `pending` and `closed`. Purchases and sales are in `GET /sales`, which AGENTS.md section 9 does not list. Neither are `GET /offers/{id}` and `POST /reservations/{id}/cancel`.

### D24. What each side of a deal sees (2026-12-26)

- Every answer with an offer comes from `loadOffers`. The buyer sees the seller and never who of the staff acted. The seller's side sees it on each offer (`handledBy`) and each sale (`soldBy`), because staff can sell at any price (Q43). The seller sees the handle and name of the buyer and how others have rated them, and after an online payment the address to send the card to.
- **Nobody learns of other offers**: not that there are any, not how high, not who. "It went to someone else" is all.
- Once an item is not public any more, the buyer sees what it was called when they made the offer, without a link or a photo. Someone who holds or bought it still sees it.
- An offer of someone else and one that does not exist give the same 404.
- After a block the buyer sees the same as for a suspended seller: the old name of the item and nothing else.

### D25. Booth sales, profit and loss (2026-12-26)

- **A booth sale always has the price that was paid**, and is never refused because of a hold: the card has left the table. The hold ends, and the person who had it sees that it was sold to someone else (Q7).
- **It works offline.** The phone sends its own id and the time of the sale. The same one again changes nothing. A time in the future counts as now.
- Nobody types in who bought it. A sale only has a buyer when it comes from their accepted offer. Otherwise a seller could put purchases, and later ratings, into the account of a stranger.
- **It is final.** AGENTS.md section 6 has no step back from completed, and the founder has confirmed that a sale cannot be taken back, also not when it was a mistake (Q35, 2026-12-26). So the app asks before it sends one, with the item and the price.
- `showId` is always in the request, also as null. A guess from the time would be wrong for someone who sells the evening before. Any show will do, also without a booth: the seller can have left, and the show can have moved or been cancelled, before a phone sends its sales. Only the seller's own books depend on it.
- Booth sales have no fee. They do not show in the feed, in comps, or in the trusted level, because a seller can type in any number of them.
- **Profit** is what the seller got for the items with a known cost, minus that cost, minus the expenses. Sales without a cost are counted next to it. As 0 they would invent a profit.
- The days of a report are those of the time zone in the request. Expenses have a day and no time.
- Only the owner sees costs, profit and expenses (Q17). Since M5 the report needs a plan (Q39): $30 a month for profit and loss, $100 for profit by show. Without one the answer is 403 `plan_required`. Costs, expenses and the list of sales stay open to every owner.

### D26. Messages, blocks and reports (2026-12-26)

- **One conversation per buyer and item** (`threads`). Offers, holds and sales have the same two sides, so it is also the one about the deal. AGENTS.md only had `thread_type`, which would put all buyers of a card into one conversation.
- Only a buyer can start one, with a message or an offer. So sellers cannot write to people who never asked.
- A first message that is sent again gives 404 once the item is not public any more, although the first one may have arrived. 200 would tell a private item from a deleted one.
- A message can never be changed or deleted, and never changes a deal.
- **A block is between two people**, in both directions, and the owner stands for the seller account. Staff can block for the seller, and only the owner sees the list and can take one back. It stops messages and offers, and closes the open offers between the two. A hold stays, or a block would be a way out of a deal.
- **A blocked person is not told.** They get the same answer as for someone who is suspended. Someone who looks for it can still find out, because the page of a listing is public (D21).
- Making an offer and blocking wait for each other (`lockPair`). Without it an open offer was left in 296 of 300 tries.
- A report keeps what everyone saw of the item, because the seller can change it. It has no automatic effect. An admin reads them (D34).
- Text is stored as typed, as plain text. No body and no note is ever in a log, an error, a job or `audit_log`.

### D27. How the app talks to Stripe (2026-12-26)

- **The buyer pays us, we hold the money, and the seller gets their share after delivery and 48 hours** (AGENTS.md section 8). At Stripe this is called "separate charges and transfers". It means that Stripe's fees, refunds and lost chargebacks are taken from us.
- Everything goes through one interface, `PaymentProvider` in `packages/providers`. Tests use a stand-in in memory that loses answers, repeats and refuses as Stripe does. Nothing of Stripe is known anywhere else.
- `packages/payments` is a new package, because the API and the worker need the same money logic.
- **Nothing calls Stripe inside a transaction.** A transaction writes down what has to happen and sends a job. The job looks at Stripe first, and then does what the state of the sale still wants. So it can run at any time, twice at once, and after any lost answer.
- A payment has two steps: it is made, which moves no money, and its id is saved. Then it is confirmed. So one that nobody wants any more can be stopped for good.
- **"We do not know" is not "no".** After a lost answer the same key is used again, or Stripe is asked what is true. Only a clear no counts as one.
- **A webhook only says "look again".** Late, repeated and swapped ones do no harm, and what no webhook told us is found by a job every ten minutes.
- Right before the seller is paid, the app asks Stripe whether the buyer has gone to their bank meanwhile, because a webhook can get lost.
- Only test keys are accepted, in every environment, and in production none at all (D36).

### D28. The states of a sale and its money (2026-12-26)

- A sale has one state for the deal and one for its money, and the database refuses every pair that makes no sense. **A sale can never be refunded and paid out at the same time.** The rules are `saleAfter()` in `packages/domain/src/sales.ts`.
- `moveSale()` in `packages/db/src/sales.ts` is the only code that changes them, under the lock of the item. It also writes the item, the hold, what has to move at Stripe, the end of a dispute, the history and the job.
- **No state waits without an end.** Each has a time (`due_at`) at which the clock ends it. The only exception waits for an admin, and raises an alarm every day.
- Fees are worked out when the offer is accepted, with the plan of that moment, and never again.
- Before shipping the seller still has the card, so it goes back to their inventory, private. After shipping a refunded item is closed for good.
- When somebody has given back a part of the money by hand before the payout, the seller is not paid until a person decides what they get (Q57). The app finds what that person does at Stripe once the sale waits for its payout.
- The clock only ends a payment that has failed. One that was never tried, because the worker was down, is still tried.

### D29. After the payment (2026-12-26)

- **Only the buyer or the clock can say that a card has arrived.** A seller's word would start the 48 hours for a buyer who knows nothing of it. The tracking services of the carriers cost money or do not allow it (rule 9).
- A dispute needs a note, and a photo unless the parcel never came. The seller can refund, take the card back, or contest. When they do not answer in 3 days, an admin decides. An admin never decides about a deal of their own.
- When either side is suspended, the clock pays nobody: an admin decides.
- A card that is on its way back stays with the dispute: the buyer cannot withdraw any more, or they would lose the card and the money. They cannot either once we have taken the item down: then an admin decides who gets the money (D34).
- The notes of a dispute stay visible to both sides after the sale. Its photos and the addresses do not.
- An open case at the bank stops the payout and nothing else, but a card must not be sent any more. While the bank only asks, and has not taken the money, it can still be sent.
- **A block or a suspension never ends a deal**, and nobody needs a verification level to pay, dispute or follow a sale that they are in.
- Ratings are possible for 14 days after an online sale, once for each side. They are shown when both have rated, or the time is over. Everyone sees the average and the comments of a seller, and never who wrote them. That holds for buyers who stay anonymous. Whoever shows their name on a purchase can be guessed from the next new rating, and the app says so (D32).

### D30. Plans and payouts (2026-12-26)

- The plan of a seller follows from their subscription at Stripe, or from a plan that an admin gives them. The app never says what the plan is. It can only ask us to look again.
- Stripe hosts the pages where a plan is bought and a card is changed. We only built cancelling, because Stripe's page does not let someone cancel who owes money.
- A renewal that fails keeps the plan for 14 days. A cancelled plan runs to the end of the month that was paid.
- **A smaller plan takes nothing away** (Q19): items stay published and staff stay, but nothing new can be published above the limit, and nobody new can join.
- Level 2 follows from Stripe: we can pay the seller, and Stripe can pay their bank. When that ends, their items are not sold online any more, and all comes back by itself. A sale that is paid goes on, and the money waits.

### D31. Bids (2026-12-26)

- **A bid is a promise to buy one copy of a card in one exact grade, or one sealed box with a barcode.** The amount is all that the bidder pays. It lasts 48 hours and names a saved card, which is charged at once when a seller accepts (DEAL-5).
- **An accepted bid becomes an online offer that is accepted from the beginning** (`offers.bid_id`). So the hold, the payment, the parcel, a dispute and the ratings are those of M4 and M5, and nothing is written twice. The bid itself is over: when the payment fails, the bidder makes a new one.
- The terms of a bid never change. Other terms are a new bid that names the old one. If a seller has just accepted the old one, the change is refused, so nobody buys two cards who wanted one. The same terms again only give the same bid a new time.
- **Everyone sees bids as they were at the last full hour, without an id, an age or a time**, and one person has only named or only anonymous bids. With live bids, a watcher in a trial market of 60 people named 51% of the anonymous bids whose maker also bid under a name. With these rules it was none (Q60).
- **The list for sellers shows the same bids as the public page.** A seller could otherwise put a private item for every card into the app and watch.
- No answer to a seller says more than "this bid cannot be accepted at the moment" when the reason lies with the bidder. A block by the seller does not stop an accept, because a seller could block one person after the other and try. A block by the bidder does.
- Accepting shows the name. So a seller who accepts and then does not sell, twice in 30 days, cannot accept more (Q61). A sale whose payment had failed when the seller ended it does not count. Neither do the first five in 30 days whose bidder paid at the table: only the seller says that they came, so those above five count.
- Whether a bid is over is the last thing that an accept says, so nobody can ask for it before the full hour. The bidder of a bid that is over is not looked at any more. Otherwise all of their old bids would change their answer together, and one named purchase that fails would tell whose they are. Until the full hour the answer is the same as for a bidder who is not ready, then that the bid is over.
- The number in the news for sellers is that of their list, also when one of the bids is over by then. When someone is suspended, a bid under their name disappears at once from both.
- Locks: a bid is locked last, after the item. The other way round, sellers who corrected a card ended in a deadlock.
- **Known limits:** two anonymous bids of one person can still be linked with luck (7% in a market of 300, 31% with 60), without a name. When one of a linked group gets a name, the others have it too. Someone who removes their saved card in the same second in which they bid can leave a bid that cannot be charged. It ends like one whose card is declined. With one slab, a seller who lies about sales at the table can read seven names in 30 days. A seller who has accepted one more bid of someone whose bank asks them to confirm can cancel it without it counting. An accept on a bid that is over answers about 2 ms faster than one on an open bid whose bidder is not ready. With many tries that could tell that it is over, but not whose it is.

### D32. Market page, comps and feed (2026-12-26)

- **A sale is public when it was made online and is completed.** A refund, a removal or a suspended seller takes it away at once. Booth sales never count, because a seller can type in any number of them (D25).
- A sale leaves the lists at midnight in UTC, after today and the 364 days before, and not at the second of its payment.
- Everything public about sales reads the view `public_sales`. It has no buyer of an anonymous sale, so no query can show one.
- A card or box that a seller typed in stays public as long as one of its sales is, also when an admin has taken the item down and put it back.
- Shown are the card, the grade, what the buyer paid with shipping, and the day. Never the seller, the item, the photo, the certificate or the time. The buyer only when they want it, and they can change it at any time.
- The typical price is the middle of the newest sale of each seller, from five sellers on. No average: one wrong price would move it.
- Grades of different graders are never mixed.
- **No rule treats sales between two people who often trade in another way.** Its effect would show who the anonymous buyers are. The RUNBOOK has a query for an admin.
- **Known limit:** whoever buys a slab anonymously and lists the same slab later under their name can be found, because the certificate number is on both pages. The app says so on the page of the purchase.

### D33. News, want lists and follows (2026-12-26)

- **One list of news.** Every part writes to it with `tell()` in the transaction of the change, so there is news exactly when something has happened, and a job that runs again tells nobody twice. A row has a kind, a person, what it opens and a count, and no text, name or amount.
- The side that has done something is not told. An admin is on no side. For a bid, the colleagues of the bidder are told like everyone else, or their silence would say who it was.
- The text is the same in the app and on a locked phone: never a card, an amount, a name or a reason.
- Nothing left the app before M8. Since then people can have news on their phone (D43).
- **A want is private.** Nobody else sees one, not even a number, a log or an admin. **Since 2026-12-30 the founder allows a number, from 10 people on and never who: see D76.** A price alert is a want with a price. It keeps what the person said and not the id of a card, so people can look for cards that nobody has listed yet.
- **A want keeps what the person said.** When an admin corrects a card or joins it to another one, only the admin knows whether the old name was a mistake, or belongs to another real card such as the base card of a parallel. So the app asks (`oldNameExists`). When it was a mistake the wants go along, and after a join people hear of the items of the other card too. Where someone has both, one stays. When the number stays the same, or a checklist takes it, the wants stay with their card. When a **seller** corrects a card, no want changes: otherwise every seller could write into the lists of strangers. **Known limit:** the want then keeps the old player and fits nothing until the person adds the card again, or somebody lists it with that player.
- A number is on a list with one player, the one that was named last. An admin who gives a card that number counts too. **Known limit:** when a list has taken the number of a typed card, and someone looks for both players under it, their entry for the typed one can stay without a card until they add it again.
- Each item is told once for each want (Q71 says for how long we remember it). A followed item only when it gets cheaper than all prices that the person knew. Whoever follows a card that is a teaser hears when it is for sale or marked for the next show, whatever its price is, and then not also as cheaper. That happens once for each follow, however often the seller changes it. Whoever followed it when it was for sale hears nothing when it was a teaser in between, only when it costs less than ever. So nobody can call people by switching a card back and forth, and the page of a teaser promises news only to somebody who does not follow it yet. An item is told when it is published or gets cheap enough. One that is on hold then is not told later, and one that is free again after a hold is no news: the list shows it. The same alert comes again after a day at the earliest.
- The news for a want list says "We found a card", because it can be a teaser. That card is not told again when it is for sale. Whoever follows it hears that.
- The list of what fits says since when someone could know of an item, and never a time before they looked for it at this price. Otherwise it would tell how long the item has been listed (D21).
- What someone follows stays when its item is deleted. It looks the same as an item that was taken down.
- Followers of a show hear when it gets a new day or is cancelled, and not of other hours or another hall (Q72).
- Whoever joins or leaves a seller changes sides. Their unread news about the same item becomes the news of the new side, and is counted again. **Known limit:** when someone joins a seller with an unread answer to an offer of their own, the next news of the shop about that item takes its place. The offer is still among their deals.
- News is deleted after 90 days (Q71).
- There is no news about payouts, plans, ratings or people who join a team, and nobody can choose which news they get. A seller from whom Stripe needs something sees it on the page Payouts.
- Lists leave out sellers whom the reader has blocked, and not those who have blocked the reader: that would tell them (D26).

### D34. Admins (2026-12-26)

- **Admins need a second factor** when the app is deployed, and it cannot be switched off in production (Q18). Without it they are treated like everyone else.
- **Nobody decides about their own case**: not the reporter, the reported person, or anyone who works for the seller. The same goes for locking someone out without a report. They do not read the note, the answer or the reason of the decision either. So there have to be two admins before the pilot.
- An admin takes an item or a rating down, warns or suspends. The person gets a notice with a reason and can answer once, also when suspended. A notice never says that somebody has reported them, and the reporter hears nothing.
- **An item that was taken down stays in the inventory and cannot be published**, also not as another item with the certificate that it had then. A sale that runs goes on, but the seller is not paid before an admin has decided, also when the buyer wants to take their dispute back. A sale that was completed before is paid (Q69).
- An admin sees of an item only what everyone sees, or what it was when it was taken down. When its seller has made it private, its page says nothing, and what people saw is in the report.
- It is written down who opened a report, a conversation or a dispute.
- Of the address of a buyer an admin sees the city, the state and the ZIP code when there is a problem with a sale. The page Address tells people so.
- The daily alarm counts reports and answers. Disputes have an alarm of their own (RUNBOOK). None names sellers who need us, whom `GET /v1/admin/overview` shows.
- Our own check finds two sellers with the same certificate, and photos that show the number of another slab (TRUST-4, Q24). Pictures are not compared: two honest copies of a card look as alike as a copied photo.
- Admins can correct and join cards. Whoever has an old link gets the other card, also while the join is being saved. So does whoever adds an item or a want with the old name, unless the admin says that there is a card with that name too: then the name is free for it. When the two have another player, whoever types the old name is asked first. The search only knows the right name. Boxes can only be corrected with SQL, and not joined. To take a join back needs SQL (RUNBOOK).
- **Known limits:** when a seller has published one slab twice and only one of the two is taken down, the other stays up. A seller who hears of trouble can give the item another certificate number before we take it down: then that one is blocked. A photo that they delete is gone for us too.

### D35. Limits (2026-12-26)

- **Everyone who is signed in is counted for themselves, everyone else by their address.** A whole hall can be behind one address, so someone who floods us there takes something from strangers around them, and nothing from people who are signed in. IPv6 counts by network (/64), because each connection has more addresses than we can count.
- 16 kinds of requests have a second limit for the person, such as offers, messages, scans and new conversations. All numbers are in `business.ts` (Q82). A limit fills up again evenly: "60 an hour" allows 60 at once and then one a minute.
- Nothing is counted for a seller, an item or a conversation. Such a refusal would tell one side what the other one does.
- **The counters live in the memory of each process.** In the database they would make every request slower. Two processes let twice as much pass.
- **What one person can have at most holds exactly,** also when a phone sends many requests at the same moment and two APIs run: open offers, open bids and their total, want list, follows, open reports, photos and published items. The database counts these. When the time of an offer runs out while a counteroffer to it waits, the counteroffer is refused with `offer_closed`, because the buyer can have made another offer by then. An acceptance that arrived in time still counts.
- Every call of `POST /threads` counts as a new conversation, also when it lands in an old one. The app sends later messages with `POST /threads/{threadId}/messages`.
- A refusal says in words how long to wait, such as 72 minutes after too many reports in a day.
- When somebody who is signed in asks too much, the log has their id, so that an admin can find and suspend them. No other line says who it was, and a stranger is never named.
- Searches take turns: only four run at once, and only two for one caller. Without that, a few people with many searches take every connection to the database, and nobody can sell.
- **When too many people wait for the database, or answers that nobody has read yet take more than 300 MB, reads are refused and writes are not.** The answer says when to ask again. The app can send nearly every write again, because of its `clientId` (D40).
- A connection on which nothing moves for a minute is ended, so an answer that nobody reads is gone after one to two minutes. It used to stay in memory for ever, and one stranger could stop the API with it in half a minute.
- Wrong passwords and codes are counted by Supabase and not by us, for each address. Their defaults would lock a full hall out, so we set our own (`supabase/config.toml`).
- **Photos have no limit for a day**, because LIST-1 says that uploads are unlimited. A seller can have 200 under way at once. The first ten of everybody are made before the eleventh of anybody.
- **A link to a photo is the same for half an hour**, so a phone loads each picture once and the storage is asked half as often. Who may see a photo is still looked up each time. When the storage is away, pages come without the new pictures.
- Three queries that run most often are planned once for each connection. That was the difference between a database that is full on a busy weekend and one that is not. It also holds behind the session pooler of Supabase, which clears a connection before somebody else gets it. Tried with its program (Supavisor), not on a hosted project.
- **Known limit:** one person with bad intentions can stop searches for people in the same hall who are not signed in.
- **Known limit:** a stranger who asks for a lot and never reads it can keep everybody from reading while they go on, but not from selling (Q102).

### D36. Without payments (founder, 2026-12-26)

- Payments come last, so the app has to run without them: `PAYMENTS=off`. Production only starts that way, and without any key of Stripe, until a person allows real payments (Q12).
- Then nobody can save a card, bid, buy a plan, begin the payout check, or sell online. Offers at the table, holds, booth sales, messages, want lists, search and photos work. Refused requests get `payments_off`, and `GET /v1/settings` tells the app what to hide.
- New items do not ship at first, because nobody could put them live otherwise (Q86). As a teaser or for the next show they work all the same.
- With a key and payments off, nothing new begins and everything that has begun runs to its end.
- Without a key a job about money ends quietly and says in the log that something waits. Everything that waits stays in the tables, the daily alarm counts it, and it goes on with a new key.
- The limits of the plans count as they are. An admin can give a seller a plan (Q80).

### D37. Who may do what in the database, and what the server can do (2026-12-26)

- **The API and the worker sign in as `app_service`.** It reads and writes our tables. It cannot change them, read the passwords of Supabase, change or erase the history (`audit_log`), or make anyone an admin. Only the migration has the owner of the tables, and its address never reaches the API or the worker.
- The password of `app_service` never goes through the SQL editor, because Supabase writes every change of a user into its log in plain text. A script sets it, and only a hash reaches the server.
- The process that decodes photos can read neither the keys of the worker nor files outside the program. It can still open connections, but has nothing to sign in with.
- An admin signs in with a second factor every 12 hours (Q84), and one who signs out has no rights any more at once. When an admin is suspended, or one does a lot in an hour, there is an alarm.
- Two handles that look the same cannot exist, such as `dallas_cards` and `da11as_cards`. Names cannot pretend to be us (Q85): the refusal says `reserved_name`, and a name may not mix Latin letters with ones that look the same. Signs that nobody sees are taken out of every field of one line.
- Backups hold the database and the photos, are encrypted, and go to another company (Q75). CI brings one back each time and looks whether people can sign in and see their photos.
- After a restore every running sale gets three more days. The clock would otherwise give the money back for parcels that are on their way, because their numbers were typed in after the backup.
- **Known limits:** whoever steals the session of a phone can add a number of their own to that account, and the owner only gets an email. Whoever takes over an old phone number has the account (Q83). What an admin did while the worker was down for more than an hour is not counted afterwards. Everyone can see which table has which cards at what price.

### D38. The contract of the API (2026-12-26)

- `apps/api/contract.json` is the frozen copy of the last version that was finished, 1.1.0 since M8. CI compares each change with it and refuses what would break an app that people have on their phones: a field or a route that goes, a new required field, a new code where the app expects a fixed list.
- From version 1.0.0 on the API only grows. A person can allow a break, and then it needs a new first number.
- **A new kind of news goes out under the closest old name,** because an app that is installed only knows a fixed list. A teaser that is for sale has `kind: item_cheaper` and a text of its own. In version 2 it can have its own name.
- CI also compares `contract.json` with the one on `main`. When the two differ, its version has to be higher, and never higher than the one of the API itself. So a break always shows in the version that the API gives out.
- **Known limits:** the comparison cannot see a new refusal code of a single word, such as `removed`. It calls some harmless changes a break, such as a looser pattern for a text. After a push to `main` without a pull request only the last commit is compared with the one before. Whoever raises the first number by hand has accepted the break, so the review of the pull request has to see that.

### D39. How it runs (2026-12-26)

- One image holds the API, the worker and the migration, so all three always have the same version. It runs on any host for containers (Q16), without rights and without writing to its own files.
- **A migration first adds, and takes away one version later.** So the version before keeps working on the new tables, and a rollback never needs the database. CI refuses a migration that takes something away, unless its first line says why that is safe.
- `/ready` says whether the API may get requests: the database answers and has the tables of this version. `/status` is what a monitor looks at: it also tells when the worker is gone, jobs are late, or Supabase lets nobody write because the disk is nearly full (`read_only`). `/ready` stays ready then, because people can still look. Both are open to everyone and say nothing else.
- Both have a connection of their own, so a lock that all requests wait for does not look like a database that is away. When the server has none left for them, they ask over those of the requests.
- A backup is one encrypted file of the database, and the photos beside it. A restore only fills an empty project, and all of it or nothing.
- **One place for backups belongs to one project.** Next to them lies a mark: the address of the storage and the time when its photo bucket was made. The backup refuses every other project before it copies, moves or deletes anything. Otherwise the project of a restore drill would push out the real backups. After a real restore a person says once that the new project is the real one.
- **Known limits of the backup:** the first one in a place takes the project that it finds, and says so. A photo that is missing in the project counts as deleted, so a restore has to be finished before the next backup.
- **Known limits of `/status`:** it does not ask Supabase Auth, Storage or Stripe, and it stays silent while somebody holds a lock: the errors at Sentry tell us. An API that gets no connection at all says that the database is down, and the code in its log tells the difference. When Supabase ends read-only, an open connection can keep it for up to half an hour.

### D40. One app, one page (2026-12-27)

**How it is built**

- The app is one page of Next.js that holds all screens. What the server sends is the same for everybody, so it can stay on the phone and opens without reception. The website is other pages of the same Next app (D47).
- **"/" is the website, and the app begins at /cards.** The service worker answers only for addresses whose first part is a screen of the app, and a test holds that no page of the website begins like one. **Known limit:** a phone that had the app before M9 shows it at "/" until its next version is there.
- Nothing that runs on the web server may import `screens.ts`, or Next puts all screens into the first page. Lint refuses it, and also a few newer functions that iPhones before iOS 17.4 do not have. The app is made for iPhones from iOS 16.4 on.
- **A phone loads little:** at most 200 kB of code for the first page, and 40 kB for each screen on top. The pages for admins come only when somebody opens one. A browser test holds the numbers, and `npm run app:size` shows them.
- An address that the app does not have, and a file that is missing, gives 404. Otherwise a phone would keep a page in the place of a script.
- **An address never opens a page for somebody it is not meant for.** Strangers go to the sign-in and come back, people without a shop go to Sell, and all others read "This is not here."
- The types of every route come from `apps/api/openapi.json` through a script of our own (`npm run client`). CI refuses a client that does not fit the API. The generators that exist make more code or need more packages, and none knows our refusals.
- Only the browser holds the sign-in. A strict policy (no script from elsewhere, none inside the page) stands against stolen tokens. The texts of other people are never shown as anything but text, and links in messages cannot be tapped.
- **A page helps itself when a file of the app gets lost on the way.** A browser never asks for it again. So the page that the server sends has a sentence and a link to load it again, which our style shows after 8 seconds, without any script. A screen whose file takes longer than a second shows its title and grey shapes, and later the same sentence.
- When a page has loaded, the focus is on its title, also when the page draws itself a second time. A browser test opens 24 pages from their lists with the keys.
- What the phone does not keep because it is full stays in the memory of the page. So every form goes on working, and a draft is gone when the page loads again. The sign-in cannot live like that. Before the app uses up a code it tries whether the phone has room for the sign-in, and says so when it has none.
- An error report of the app has the type, the place in our files, the pattern of the address, the version, the browser and the number of a request that failed on our side. It has no text, no name and no address.
- Light only, and only in English. Everything that can be tapped has at least 44 pixels, and CI checks each screen for people who use large text or a screen reader.

**What it says**

- The app decides nothing about money, permissions or states. It shows what the API says, and each refusal in plain words. A code that it does not know shows the message of the API, so the API can grow while old apps are open. The only amount that it works out itself is offer plus shipping, to say what will be charged before the offer exists.
- **What a state means stands in one file for both sides** (`src/text/states.ts`), and a second time in its test, so nobody changes a meaning by accident. A state that an old app does not know says that something is new, and never a code.
- The words for the fields of a form, for lists and for photos (`src/text/problems.json`) come with the screens that need them. The first page only has the refusals (`refusals.json`).
- A list and an offer know less about a sale than its page. Where they do not know whether somebody has to act, or whether a card may be sent, they say so and lead to the sale.
- **A number of `business.ts` comes from the API, or the text does without it:** cancelling counts "too often". The numbers in the texts of the sign-in belong to `supabase/config.toml`.
- People type "1,250", "$40" and "40.5". The app does not guess what "1,25" means, because it can be 1.25 or a slip in 1,250. **Known limit:** whoever has a keyboard with a comma and no point can only type whole dollars.

**When it asks and sends**

- **A request is sent again only when that is safe:** up to three more times, after no answer, 429 and 503, with the same `clientId`. When the API asks to wait for longer than a minute, the app says from what time on it can be sent, and the person sends it. Nothing goes out by itself when the phone has slept for more than a minute meanwhile. What would be made a second time, such as a new show, a list or a payment card (`ONCE` in `src/api/repeat.ts`), is not sent again after a lost answer: the app says that nobody knows whether it has arrived.
- **The `clientId` of a request without a clear answer stays on the phone for an hour.** Whoever types exactly the same again in that time sends the same request, and not a second one. When the first one had arrived and is over by then, the app does not say that something was sent, but that it had arrived before.
- **An offer is only sent when the price and the hold are still what the person has seen.** The app asks once more after the tap. When something is different it sends nothing, and the form says what has changed. It waits 4 seconds for that answer. When none comes, the offer goes out all the same, and the API refuses it when somebody has the card on hold or when it costs less by now.
- **Before open offers end, the seller reads that.** The app looks for them when somebody takes a card down, makes it "Coming soon" or ends its online sale. It waits 4 seconds for that. When no answer comes it asks all the same: "If somebody has an open offer, it ends." **Known limit:** whoever leaves the page in these seconds is not asked, the card stays as it was, and nothing says so.
- Where a button asks first and then sends, it is off without a connection and says so. Otherwise somebody would say yes to something that cannot be done.
- **A button that has waited for 8 seconds says so:** "This takes longer than usual." It stands in the button, because everything else of a long form can be out of sight. The app goes on trying meanwhile.
- **While the API is away, nobody asks faster than on a good day.** A page that looks again by itself waits longer each time: each pause is half as long again as the one before, five minutes at most, and never less than the API wants. Only failures in a row count, and not the time since the last answer. They count from the beginning when somebody taps "Try again" and when the phone was away for more than ten minutes, so one bad look after an hour in a pocket does not make a page stay old. What waits on the phone asks every 10 seconds at most while nobody answers, because reception can be back for a few seconds only, and every minute at most while the API says no. There is some chance in these times, so that a hall does not come back in the same second.
- An answer that comes late never takes anybody away from the page where they are by then. A question that comes late is not asked on another page, and what is said there about a card has its name, except for a plain "Saved." Whoever leaves the page of an own card or the inventory while something about their cards is on its way, such as "Take it down", "Save", "Delete", "Show" or the end of a photo, reads on the next page when it did not work, because others may still see what they believe is gone. **Known limits:** for everything else, such as an answer to an offer or a form of the shop, the next page says nothing. The page where it belongs shows how it is. When the connection goes away together with the answer, the next page can say "It was not taken down", "It was not saved" or "The photo was not deleted" although it was.
- **Two people who change the same show or card of the catalog see each other's changes.** Only what somebody has typed counts as theirs, and what a colleague has saved meanwhile stands at the field as "Now: ...". A card of the catalog has no version, so the app loads it once more right before it saves. **Known limits:** a gap of milliseconds stays there. What an admin types on the page of a card of the catalog or of a show while "Save" is on its way is lost.
- A list of cards is always looked through first (`dryRun`). After a lost answer the app asks in the same way whether the list has arrived, which adds nothing. As long as it cannot find out it says so, and never that nothing was added.
- After a page of Stripe the app asks our server, and our server asks Stripe. What stands in the address (`checkout=done`) proves nothing.
- **Nobody is locked out, nothing is taken down and no money moves with one tap of an admin.** There is always a form with a note and exactly what people will read. A private conversation loads only after a second tap, and never again by itself, because each look is written down.
- **Next hears of no step inside the app** (`src/router.tsx`). After a page has loaded again it does not know the steps from before. On the way back it asked the web server for a page of its own, and began the app anew when that came: an open sheet closed, and a typed price was gone. A step back to an address that is no screen any more, such as "/", loads the page of the web server.
- Going back shows a list as it was, without a request. It loads again when something about it has changed, and after five minutes. New words in the search are a step for the back button, and a filter alone is not.
- **Opening a card costs one request,** and two with payments on. The own hearts and offers, the shows and the number on Deals are kept for five minutes. All of them load again when somebody comes back to the app, and all but the shows when there is news. After an own action only what the write names in `refresh` loads again, so every new write has to name what it changes. What shows own cards and sales stands in one list for all of these writes (`src/api/about-items.ts`). `GET /v1/items` in `refresh` stands for the inventory on the phone, with its holds and tables. **Known limit:** a show that was moved or cancelled can look as before for five minutes.
- The app remembers on the phone which show somebody is at: the one that they have opened while it was on, or the only one that is on. It never asks for the location.
- **Known limit:** in a full hall a phone often does not notice that it had no connection. A page that did not load then waits for a tap on "Try again", or until somebody comes back to the app.
- **Known limits with payments on:** when a buyer pays again and the bank needs a while, the page behind the form still says that the card was refused. Nobody can pay twice. A list of sales does not say that a bank wants the money back, only the page of the sale does. When a shop has more than 100 open sales, an old one can be missing under "Pending".

### D41. Sign-in by code (2026-12-27)

- A code to type, and no link: on an iPhone a link opens Safari and never the installed app. The mails have no link at all (`supabase/templates`).
- A code by email has 8 digits, because Supabase counts wrong codes only for each network address and never for the person. Somebody who tries all day from one address would find a code of 6 digits with a chance of about 8%, and one of 8 digits with less than 0.1%. Codes by text message have 6, because phones fill them in. **Known limit:** for an account with a phone number the 8% stay (Q83). Its owner would get a text message for each new code.
- A phone number without a country is one of the United States.
- The iPhone can close the app while somebody reads the mail. So the app remembers for half an hour that a code is on its way, and what the person wanted to do. When the answer of the server gets lost, it offers "I have a code", because the first one can be there already and the server sends the next one only after a minute.
- The app on the home screen of an iPhone knows nothing of a sign-in in Safari. So the sign-in in Safari first asks to put the app there.
- Whoever wanted to make an offer or write a message sees it after the sign-in as they had typed it, for an offer also how they want to buy and who pays for shipping. They tap once more: minutes have passed, and the card can be on hold. The same goes for whoever still has to choose a name or to confirm the second contact, also when only the API knows that, or when the phone closes the app meanwhile. It is kept for half an hour. **Known limit:** a bid is not kept in this way.
- What a stranger wanted counts only for the page on which they wanted it. Whoever signs in from another page of the same phone does not get their heart. Nor does whoever has the code sent to another address than before, because nobody taps once more before a heart is set. **Known limit:** whoever corrects a mistake in their own address has to tap the heart again. An offer, a message or a want of the stranger stays, because it only opens a sheet. Until then the sign-in says what becomes of it, such as "Your offer is not sent yet. It is filled in again after this."
- Whoever signs in without an account chooses a name right away, also when they came from a public page. Otherwise the heart or the offer that they wanted would be lost.
- **Bad reception never signs anybody out,** and no trouble at Supabase does. Only six of its answers do, such as a sign-in that was ended, and one of our API: `signed_out`, when the owner has signed out on all phones. When the API refuses a token for any other reason, also a new one, the person stays signed in. Otherwise an API with one wrong setting would sign out everybody.
- "Sign out on all my phones" is one call to our API, which ends the sign-ins at Supabase and on our side at once (D10). Without an answer the app says that the phones may still be signed in, and the person stays. When the API asks to wait for up to a minute, the app waits and sends it again.
- A page that the browser has kept for the way back, or that the phone has put to sleep, has not heard of a sign-out in another tab. So it compares the person when it comes back and when somebody looks at it again. **Known limit:** tried in Chromium with the event of Safari, and not on an iPhone.
- **The sign-in says the same for an address that has an account and for one that has none.** Only somebody who is signed in and adds a second contact reads that it belongs to another account, because Supabase says so itself. Two accounts of one person are not joined.
- **The second step of an admin** is set up on a page that only admins can open. So they get the rights in the database first, and the rights count only with the code (D34). The key for the authenticator app is on the page once, as a QR code and as text to copy. It is kept nowhere and never in a link. An admin can have two phones for codes, and the code of either is good.
- Every page for admins asks for the code by itself when it is missing or older than 12 hours (Q84). So does the page to run a show: without the code an admin is like everybody else there, and the show would seem to be missing.

### D42. Without reception (2026-12-27)

- **Every new item, photo and booth sale goes through a queue on the phone,** also with reception. So there is one way and not two, and nothing depends on the moment in which the connection breaks. "Saved on this phone" only stands there once it is on its disk.
- A sale goes before everything else, and photos have a lane of their own, so that a card which is sold does not wait for a picture. Photos go out one at a time, and none begins while something small can go out. When a photo fills a weak connection so that nobody answers any more, it stops and begins anew after the sale.
- **A photo gets as long as it needs.** The app gives up only when nothing has moved for two minutes, and tries again after 5 seconds, later after up to 5 minutes. A connection that breaks never counts against the photo. Only when the storage has refused it ten times, the person is asked, and nothing is wrong with the photo then. A photo that breaks off lets all the others go first, because a smaller one may get through, also one that somebody has taken in its place.
- **What has arrived is written into the list of cards first, and only then counts as sent.** When the phone is switched off in between, the same request goes out again at the next start, and the API makes nothing twice. The other way round a sold card would stay for sale in the list, or a new one would be missing and be added twice. A test switches the phone off after every single write.
- **A phone that is full still sends what waits.** What it cannot write down it remembers as long as the page is open, and after a new start the same request goes out once more. Photos that have arrived make room. The pages Waiting and Scan say that nothing new can be kept. When somebody taps or types something that the phone cannot keep, nothing changes, and the same sentence stands next to the button. Who corrects a sale then also reads that it stays as it was, because it goes out like that. Only "Try again" and "All right" work all the same: the first is the same request once more, and the second only says that somebody has read it. Every 5 seconds the app tries whether there is room again.
- **The clock of a phone can be wrong.** The phone remembers by how much, also for a start without reception. A sale that was made before the API was heard gets its right time when it goes out. **Known limit:** when somebody has changed the clock since the last contact, the sheet can say "Not at a show" although one is on, and the sale stays without its show.
- What was sent and got no answer is locked until the answer is clear, because the API may have saved it as it was. It is sent again with the same id, and the API makes nothing twice (D25). The price in the answer of the API counts, and not what the phone remembers. A clear no stays one: when the API does not take the sign-in and it cannot be renewed at the moment, nothing was done, and the entry can still be changed. After a request without an answer the app first asks whether the API is there before it sends the next thing, so that the next one can still be corrected.
- **What somebody is changing or deleting at the moment is held back.** A sale is final, and the old price must not go out while they type the right one. When it has gone out all the same, the app says that it is too late. For a card or a photo it also says where that can still be changed, because only a sale is final. **Known limit:** another open tab does not know of it and can send it. Then the sheet closes, and the app says what has become of the sale.
- **The app never guesses who has bought a card.** A hold that has ended counts as none. When a new one turns up while the seller types a price, they have to say who it was. Whoever buys it online is at home, so an online buyer is named and never chosen by itself. After "It was another card" the app asks as before every sale: the price, the time and the show of the refused sale are filled in, and the seller says who bought the card.
- **A sale after the show:** the phone also has the shows of the last seven days, so somebody can say at the hotel, also without reception, that a card was sold there. As long as one of them is in the list and none is on, the app chooses nothing: no route changes the show of a sale afterwards.
- When two people sell the same card, the first sale that reaches the API counts, also when the other one was made earlier. The other person reads who has sold it, when and for how much, and says whether it was the same sale or another card.
- One tab sends at a time. When it has not finished after 30 seconds, or has said nothing for 3 minutes while it sends photos, the phone has put it to sleep and another one goes on. Two at once do no harm.
- What the API refuses for good stands on the page Waiting, with a sentence and what the person can do. Nothing is thrown away silently. Only the photos of a card that is sold go, and the app says so. A photo of a card on hold waits until the hold is over.
- Whoever is taken out of a team keeps what they have not sent, and reads that they should give it to the owner. The inventory of that shop is deleted from their phone. When they are on the team again, they can send it.
- Not in the queue: changing or showing a card to others, offers and messages. A price that arrives an hour late does more harm than none.
- The inventory is on the phone too, so that a seller can look up and sell without reception: the unsold cards of the chosen shop, 5,000 at most, the newest first. Pictures are not. The cost is only on the phone of the owner (Q96). The app loads it again when it is older than ten minutes, when the API says that something in it is wrong, and after an own action that changes it, such as an accepted offer, a hold that was ended, a sale that was cancelled or a new table. While it is loaded for the first time, each 100 cards are written to the phone as soon as they have arrived. Whoever closes the app then, or whose connection breaks or hangs, has these cards without reception. The app says how many of the newest are on the phone, and goes on loading later. The phone has the list of one shop. A card that is sold or deleted goes from it also when somebody has chosen their other shop meanwhile. **Known limits:** each of these loads all unsold cards again, 50 requests for 5,000. What a buyer or a colleague does shows after ten minutes at the latest. When a phone is switched off in the very moment in which a card is deleted or changed on its page, the list shows it as before until it is loaded again.
- How many cards the shop has and how many of them others see are counted on the phone, so that both numbers are of the same moment. Only the limit of the plan comes from the API.
- **What a buyer has seen at a show and what they got there is only on their phone** (D79), by person and show, for the last three shows, and it goes with the sign-out. The list itself is not kept yet: without a connection the page stays as it was, but it does not open anew.
- After a sign-out nothing of the person is left on the phone except what waits (Q95). A phone that was signed out elsewhere deletes its copy at the next contact. The API refuses its next request, whatever time its token has left, and the phone forgets the sign-in, also when Supabase would still renew it. **Known limits:** a browser writes some of this to the disk a few seconds later, so a phone that is switched off right after the sign-out can still be signed in when it starts again. "Jordan had it on hold" goes with the sign-out too, also when nobody has read it.
- Safari deletes what a page has kept when nobody uses it for 7 days, unless the app is on the home screen. The page Waiting says so on an iPhone.
- The page itself is kept by a service worker, which never keeps an answer of the API. `SERVICE_WORKER=off` empties it on every phone at its next look for a version, before the old version has let go, and never touches what waits. It never removes itself, because the address for news would go with it.
- **A phone takes a version whole or not at all,** and copies the files that it has already. A version is the build together with the settings, so a changed setting reaches every phone too. The page carries its version, so the page of one server is never mixed with the files of another during a deploy.
- **A new version arrives in the background, and nobody waits for it.** As soon as all of it is on the phone, the phone opens that one from then on. A page that is open goes on with the files of its own version, which stay for that. It loads the new page when the app is in the background and nothing would be lost, or when somebody taps "Load it". Lost would be typed text, and also a scanned slab, a list that was looked through, or what is not saved about a card on another page. **Known limit:** "Load it" does not ask first when something is not saved. What is typed stays, also in another tab. The only exception is a version that the API refuses (426, not used yet): the page loads at once, because nothing of it could be saved any more. We first asked the browser to change the version at the tap: in about 1 of 10 tries Chromium then let the old one go on for half a minute, and the tap did nothing.
- **Only the version in charge says which one the phone opens next,** and the page asks it. We first guessed by the files on the phone. That failed on the way back to a former version, and Safari does not always tell a new version that it is its turn, so "There is a new version" stayed for ever. For the same reason no version deletes the files of one that still arrives: when two came out within seconds, the phone was left without the app until the next one.
- When a page is broken, "Load again" takes the newer version if there is one, because that can be the repair. When it breaks once more, the app also forgets what the API has said last about the person and the settings, because it starts with these answers.
- **A new version of the app goes on with what the one before has kept,** also after the API has got new fields: it comes in the background, and somebody can open it for the first time in a hall without reception. A test does this with answers of API 1.1.0, in which the new fields are missing. Only answers from before `KEPT_SINCE` (`apps/web/src/kept.ts`) count as none, because the app would break with them at its start. The number of the API itself says nothing about that. We first compared with it, and each new API would have taken the cards from every phone until it was online once more.

### D43. News on the phone (2026-12-27)

- **Push is the careful default for Q41:** it is free, needs no account, and only reaches people who said yes. The app asks below something that somebody has just done, such as an offer, a want, a table or a new card, and never at the start. "Not now" is quiet for 30 days, and it asks three times at most, for each phone and not for each person. The switch is under Your account. In Safari on an iPhone the app shows how to put it on the home screen instead, because news does not work there.
- Web Push with about 100 lines of our own on `node:crypto`, and no package. The text of a message is one of our fixed sentences and stands as the title.
- What stands on a locked screen has no price, no name of an anonymous bidder and nothing that only the app may show.
- The addresses of phones come from strangers. The worker only calls those of Google, Apple, Mozilla and Microsoft, follows nothing to elsewhere, and never waits long. News in the app never waits for a push.
- **A phone belongs to whoever has signed in on it last.** Whose it is, is looked up before each message, also before the second try. Whoever signs out gets no more news there: the API forgets the phone, and the browser gives its address back, also when the API cannot be reached.
- The switch says "on" only when the browser has given an address and the API knows it. The app compares the two at each start, because an iPhone does not say when its address has changed, and tells the API once a week that the phone is still in use.
- News is marked before it is sent, so nothing goes out twice. When a service does not answer we try once more after two seconds. When three different people in a row did not get theirs, the service counts as away until the next run a minute later, for up to an hour. Three, because one person alone can have phones that never work.
- There is one message at a time on a phone. A new one takes the place of the last and rings again, because an offer can end after 30 minutes. While the app is open it makes no sound.
- **Known limits:** when a service is away for longer than two seconds, the dozen people who were tried just then have the news only in the app. "Sign out on all my phones" takes every phone of the person off the list. On those that they still have they switch the news on again. A message for a phone without reception can still arrive for up to an hour, also after a sign-out.

### D44. Scan and photos on the phone (2026-12-27)

**Scanning**

- One program reads the codes on all phones (`zxing-wasm`), because Safari has none of its own. It lies on our own address and works without reception.
- Ten slabs in a row with a price of three digits take 52 taps: one to open the camera, for each slab the grade, three digits and "Next", and one to finish. Without prices it is 22. "Next" never waits for the network.
- **A number is believed when it came from a link of the grader, or was read three times.** What the app does not understand is never shown, kept or sent, because a code can be anything, also the password of a Wi-Fi.
- **The same slab or box counts again only after it was away for a second.** Only pictures that were really read count for that, so a slow phone or a pause never makes two boxes out of one.
- **Nothing opens by itself** while an item is open, while somebody types a number or takes photos, or while a photo of a code is looked at. Before that, a late answer could wipe a price that somebody was typing.
- The camera opens only after a tap, and is given back when the app is put away, the page is left or its sheet is closed.
- **Everything has a second way.** Without a camera the page says why, and offers the camera app of the phone, a photo from the library and typing the number. After 8 seconds without luck it offers them too.
- **Nobody waits for the reader of codes.** When it is not there after 4 seconds, a person looks at the photo and sets the corners, and the server compares the number.

**Photos**

- Each photo is drawn anew on the phone before it is kept: upright, at most 2,400 pixels long and 1.2 MB large, and without the place where it was taken. The same goes for the photo of a problem.
- The phone finds the slab with the same code as the worker (`packages/slab`). 508 drawn photos gave the same corners and doubts as before it was shared, and 170 of them the same pictures, byte for byte. Only the small copy to look at is made differently on the phone, so it is sure less often there, and asks. The straight picture itself is always made by the worker. Since D56 the phone shows the same one before.
- **The corners go to the server only when a person has seen them.** They can be set again at any time, by finger or with the keys, because "It fits" is tapped quickly.
- **The photo of another slab never counts, and is never taken silently.** The phone uses the rule of the server for it. For a card of PSA that includes a barcode with another number.
- **Of two fronts of a card the API keeps the one that it hears of last.** So a photo that was taken again waits on the phone until the one that it replaces has arrived. Otherwise a lost answer would bring the blurred one back.
- No browser says how much room a phone has, so the app cannot warn before. When it cannot keep a photo, it says so at once, and as soon as it could not write something down it says on the scan page that nothing new can be kept.
- The hints of `SLAB_CAPTURE.md` are shown and stop nobody: every photo can be taken. There is no shutter that releases by itself.
- What this differs in from the specification: the small preview of the corners has 100 x 165 pixels in place of 300 x 495, so that photo and preview fit on one screen. The camera starts without zoom, with a button for 2x. On a phone of up to 700 pixels in height it is hidden while an item is open, so that the number pad and "Next" fit.

**Known limits:**

- All of it was only tried with drawn slabs. How well real labels, glare and scratched cases are read is not known (Q25, Q93). A barcode that is read wrongly can ask "Is this the right slab?" without a reason, and two taps go on.
- What somebody has typed on the page of an item or under "Type it in" and not saved is still there when they come back, with "Not saved yet." The note goes as soon as the API has all of it, also when the answer comes after they have opened the page again or got lost on the way. What they type or choose while an answer is on its way stays, also when they leave the page and come back meanwhile, and also when it is the old value again. **The app remembers what it has sent about a card** (`own-changes.ts`), until it is loaded again. When the API says that somebody was quicker, and it was only this page, the app sends the change once more by itself for the new version, but nothing of it that the person has changed again since. A new version without an answer only counts as its own when the card has what was sent and nothing else about it is different. In doubt it was a colleague. When the colleague has changed something that is typed here and not saved, the person sees both before anything is overwritten, also when the rest is as they wanted it. Otherwise two own changes at once or a lost answer would read as "Somebody on your team changed this". What is typed counts as saved only when the API has it and nothing else about the same field is on its way. What is typed about a card goes when it is sold or deleted, the cost too, and the sale asks for that again. Only a cost that is typed on the page of a card that is sold already is kept. **Known limits:** the app does not know a change from another tab as its own, nor two changes of who can see a card, one after the other in the inventory. Then it says that somebody on the team has changed the card. Nothing is lost, and the next "Save" works. "Undo my changes" and "Not this one" do not take back what is on its way already: the page then shows what was sent. All of it is only in the memory of the open page, because of the cost. So it is gone when the app is closed or loaded again, and after a sign-out.
- When the first answer about a photo gets lost, its place stays taken for up to three hours and counts towards the ten photos of a card.
- A camera that is only 1,080 pixels wide can get the hint "too small" for a good photo.

### D45. Where the app differs from the prototype (2026-12-27)

| Prototype | App | Why |
| --- | --- | --- |
| "Buy now" | "Make offer", with a button for the full price | Q40: it would hold a card for free |
| Price of a teaser in five places | Nowhere | A teaser never tells its price (D21) |
| "Sold at booth" with one tap | The same button, and then one question with the price in its button | A sale is final (Q35, Q98) |
| New cards are live at once | Only their shop sees them at first | LIST-2, Q98 |
| "Private" | "Only my shop" | The whole team sees the card, and no buyer does |
| Cost in the list of the inventory, and sums such as "Cost on hand" above it | On the page of the item, behind a tap. Profit has the page Money. Above the list are the number of unsold cards and filters with their numbers | A seller turns the phone towards the buyer |
| Buttons at the top | Five tabs at the bottom on a phone | One hand holds a slab |
| Heart on the photo | Below it | It covers the grade on the label |
| Moving line with prices | A line "Sold lately" among the cards on All cards. It stands still and people swipe it. It only has cards that were sold, never asking prices and never a buyer. It shows with payments on and from 10 sales in 30 days (D65) | The one of the prototype moves without end, and showed asking prices |
| "Verified seller" | Name, handle and stars | Q34 |
| Team with a third role, Manager | Owner and staff, each with one line in the box "Roles", invited by email address. We send no mail | Q43, D12 |
| Chart of prices, "Recent trades", filter "Has bids" | One page with all copies of a card, a button for each grade, and sold prices that open with a tap. After the first sale here they have a chart with a dot for each sale, for 30 days, 90 days or a year (D66). Whoever sells has a page of their own there, with "Recent trades" (D78) | The API has no filter for bids. The chart has no average and no trend in words |
| "Buy from" with a button to buy | Up to five other copies of the same card in the same grade, or of the same box, the cheapest first, with seller, place and price. A copy that another buyer has reserved says "On hold". A tap opens the page of that copy | A button "Buy" would hold a card for free (Q40). The page of a card that is "Coming soon" has no price at all, also not that of another copy (D21) |
| Order "Most bids", and "2 bids, high $385" on each card of a list | Bids are on the page of the card. The orders are Recommended, Newest, Lowest price and Highest price | The API has no order by bids, and a bid is for a kind of card and not for one copy |
| The fee in dollars while a seller types a price | The rule in words. The amount stands with each offer, bid and sale | The app works out no amount by itself (D40) |
| "Watching" as a switch among the filters | A page of its own, with cards, the want list, sellers and shows | A switch among the filters has no place for the other three |
| "Team" as a main button, with a name for the company | Under Your account. The shop has the name of its owner | Five tabs fit on a phone, and most sellers are alone |
| A row with the numbers of the booths among the filters of the list | Show, then the number of the booth, then its cards (D79) | A show has hundreds of booths, and people walk from one to the next |
| A button "View and buy" or "Make offer" on each card of the list | The whole card opens its page, and the button is there | Two things to tap in one small card are easy to miss, and nobody should offer before they have seen the photo and the seller |
| "2024 Court Series Marcus Vale Rookie #12, Gem Mint 10" | "2024 Court Series Marcus Vale RC #12, PSA 10": year, set, player, parallel, RC, number, print number, then grader and grade. Only for reading (`nameCard`). Whatever is compared keeps the old words with "(base)" (`describeCard`), and stored names are not rewritten | "RC" and the name of the grader are what the rest of the app says. Without "(base)" a base card and its parallel could look the same to a comparison |
| Accept, Counter and Decline in the list of deals | On the page of the offer, and since D77 and D79 in a sheet on Home and at a show. "Accept" is also on the page of a card for whoever sells it (D78). A question comes first in all of these places | There stand the time that is left, the other person and what the seller gets. Accept holds the card, so it should not happen with a slip: the button on Home, for buyers and for sellers (D81), and at a show only opens the sheet |
| "No returns unless damaged or fake" on each card | Only on cards that ship | TRUST-3 is about parcels |
| Pale borders, grey text | Darker ones | A hall has bright light |
| Filters at the left of the cards | The same from 1200 px on, and below that a sheet has them. One button clears the filters and keeps the words, the sort and what a link was about. They appear together with "At the show" | The menu is on the left from 900 px on, and there would be only about 370 px left for cards. Booth numbers, "Watching" and "Has bids" are no filters, for the reasons in the other rows |
| A price of 26 in the list, of any length | 26, also for "Ask me", and 20 for a long one such as $12,500.50 on a phone. "Coming soon" has 17. The page of a card has 44, on the smallest phone 40, and titles have 24 on a computer. With online payments a long price on that page is smaller from the start, so that the highest bid fits beside it | An amount stays in one line next to another card, and nothing moves when the bid arrives. The founder asked for the sizes of the design on 2026-12-29 |
| "Buy now", "Make offer" and "Place bid" in one row | On a computer the main button has a line of its own, and "Place bid" and "Add price alert" stand below it | The main button also says how the own offer stands, which is long and comes a moment later. Nothing below it may move then |
| The search for cards at the top of every page | On a computer on every page with the menu, in the place that it has on All cards, with "Look up a slab" at its end. On a phone only on All cards, on Home and on the page of a show that is still to come. While a show is on the search of a computer finds its booths, its shops and its cards (D79). Not where a camera or a form step by step fills the page. It scrolls away with the page, and the line of the page below it stays | On a phone it takes a whole row. The founder said yes to it on 2026-12-29 |

What the prototype does not show:

- Where the app counts it says "cards", "copies" or "found", and never "for sale": a card that is "Coming soon" counts too.
- Sold prices are only those of completed online sales (D32). As long as nobody can pay online every card says "We have no sold prices for this one yet.", also after a sale at a table.
- A buyer can block a seller only after a message or an offer, because a block belongs to a conversation (D26).
- On Deals, "Pending" is about all shops of a person, so nobody is forgotten who waits in the other one. Sales and Messages, and their numbers, are only about the chosen shop. "Your turn" also has a card that the buyer still has to pay at the table. The API does not count that one, so the list can have one more than the number on the tab.
- The QR code for a table holds the address of the shop (`/sellers/<handle>`). That of the table ends with its show. Both make their show the one that the phone is at. "Scan a booth" on the page of a show finds the booth of that shop (D79).
- **Known limit:** nobody can begin a bid for a grade that has no copy, no bid and no sale yet, because the page of the card has no line for it.

### D46. Running the app (2026-12-27)

- The web app is an image of its own, without any secret: it stops when it sees one. It faces everybody, and what it does not have cannot be stolen. It is built without a network after `npm ci`, so Next cannot install anything by itself.
- The policy has a new number for each page and allows no script and no style by its text. A page that a phone has kept has the same number until the next version. Stripe and Cloudflare are only in it when there is a key for them. Neither was tried with a real account.
- Next sends the lines that describe a page after the page when they are not ready at once, and then no browser offers to install the app. `htmlLimitedBots: /.*/` switches that off. Only the first request after a start waits, for less than 0.1 seconds.
- The browser tests (`test/app`) start the real API, worker, sign-in and photo servers. Stand-ins are Stripe, the services for news and the check against bots, and the app has no code for tests. Tests with `@iphone` in their name also run in the browser engine of iPhones, only on GitHub.
- Errors of the web server itself are only in its log, and not at Sentry.
- Next also makes small files, from 3 kB on (`minChunkSize`). Otherwise it copies what a few screens share into each of them, and a phone loads all screens in advance. The setting is experimental, so measure again with `npm run app:size` after an update of Next. What the first page needs anyway, and many screens too, stands in the file of the app itself (`often.ts`): that took 70 kB of copies out of the whole app, and the first page did not grow (D79).
- **The web server stays when many come at once.** Next packs each file anew for each reader and needs half a megabyte for it, so 200 phones that opened the app in the same second filled the 512 MB of the web server. Now it packs 200 answers at the same time at most, and the others go out as they are, two to three times as large. A limit for the connections would refuse people of a full hall. It also keeps nothing of what somebody sends with a request, because no page takes anything. **Known limit:** it does not count callers. Some thousand connections that ask and never read still end it, and only the host can stop those. It is back within a second, and phones that have the app notice nothing.
- Its settings are read when it starts and not when it is built, so staging and production run the same image. A changed setting reaches every phone as a new version, except `APP_URL`, `SEARCH_ENGINES` and `WEBSITE`, which only the web server uses. The phone knows `FORMER_APP_URLS` since D79, to read the signs that were printed before. A new text of a lawyer (D49) is a new version too.
- **Our own address never comes from a request,** because anybody can write one there. `APP_URL` stands in canonical addresses, previews, robots.txt and the way from www.
- **An address that we had before leads to the present one** (`FORMER_APP_URLS`), for example from the address of the pilot to our own domain. Printed codes for tables keep their address for ever. A phone that has the app from there forgets its files, asks us, and is led on. **Known limits:** the old address has to stay switched on. Whoever has the app from there signs in and installs it once more, and what still waited on that phone stays behind. So does everything else that the app has kept at the old address, such as the sign-in and what the cards have cost, unless somebody has signed out there before. **So nobody else may ever get the old address,** and the RUNBOOK ends all sign-ins on the day of the move.
- One address for the app and the API is recommended: with two, each page asks twice as often. The host sends `/v1`, `/ready` and `/status` to the API.
- The API goes out first and the web app second, and back the other way round.

### D47. The website (founder's brief, 2026-12-28)

- The name is Dealt Cards, a setting. The pages are home, for sellers, for buyers, pricing and the waitlist. They take the place of "how it works" and "plans" in AGENTS.md section 12. Sellers with a booth come first.
- **The logo (the founder, 2026-12-29):** the files that the founder sent are in `apps/web/logo`, unchanged. The name stands at the top of the website and of the menu, in black. The sign in the tab is the black D with nothing behind it, and white where the browser is dark (the founder, the same day: no box). On the home screen and in shared links it stands on white, because a phone puts black behind a picture that one can see through. `npm run icons` draws all of them from `mark-black.svg`. With another name in the settings there are letters as before. A phone that has the app on its home screen keeps the old sign until somebody puts it there anew.
- **What it says first (the founder, 2026-12-28, the first words again on 2026-12-29):** this is the **convenient** marketplace for card shows (the word "convenient" came on 2026-12-29, in three lines: The convenient / marketplace / for card shows.), because it is for the table at the show and for selling online from there, and sellers and buyers have one place for their inventory, deals, want lists and payments. The four stand as one group on the home page, in both states. Each says only what the software does: a want list is private, so no page tells sellers that they can see it, and at a booth the buyer pays the seller while the app keeps a record of the sale. While nobody can pay online, the first sentence of the open website says "sales" in place of "payments". On 2026-12-29 the founder put another thought first: **a booth stays open before, during and after the show, so that the inventory never stalls, and buyers can ask for a card.** It is the first sentence of the home page and of the page for sellers, and both have a part with what happens before, during and after. To ask means to write to the seller, which is possible at any time. An offer is still only possible while the show is on (Q36). "Every booth, every card." is the last headline of the home page, and the lines for sellers and for buyers have their own parts there.
- **It is about cards.** That the app also takes sealed boxes is one small sentence on the page for sellers, and stands in no headline, no lead, no title, no description and no picture of ours. The boxes of sellers are in the search and not on the home page. A test holds this.
- **It has two states, `WEBSITE`:** `coming-soon` (the default) has the waitlist, and no page leads into the app, except one quiet link in the foot for those who test it. `open` has the search, cards of sellers and the sign-up. The app itself works in both.
- **Coming soon it shows the price list of the founder as planned prices that can change.** Open it shows only what the plans of the software do. The two differ, and somebody has to decide before a plan is sold (Q58, Q70, Q103):

  | In the founder's list | In the software |
  | --- | --- |
  | $30: bulk scan, comps | Everybody has them, also for free |
  | $100: export | Not built |
  | Corporate: contact us | Nothing of its own. An admin can give the plan |
  | $30: unlimited publishing, profit tracking. $100: team logins, profit by show. All fees | The same |

- Every price, limit and time on a page comes from the API, and every fee from the same function that charges it. When the API has never answered, a page names no number and does not say that nobody can pay. A sentence that depends on a number, such as "It is more than 4%", is only there when it is true. Without payments the open website names no price and no plan.
- No page says that cards are checked in any way, or names users, reviews, partners, graders or prices of other sites. A test looks for such words in all texts, titles and descriptions.
- It has no script of its own except the form of the waitlist, no cookie and no storage. The policy is the one of the app.
- The home page shows at most eight cards, those at a confirmed table first. It never says who sells them, and asks search engines not to quote them. While a show is on, the tile names it behind the table, because two shows can be on.
- **The pictures show the founder's own graded cards (the founder, 2026-12-29):** Mickey Mantle of 1952, Bryce Young of 2023, LeBron James, James Harden and Rui Hachimura of 2025, and a wide card of Kobe Bryant and Michael Jordan of 2007 with two signatures and two patches. The founder has confirmed on that day that all six cards and all six photos are theirs, and that the prices may be made up. No drawn card and no card of 1888 is left, not even the back of one. A card is shown as it is: the slab is cut out of its photo and stands in a scene with light and shadow, and nothing on it is drawn or repaired. The photo of the wide card ends before its case does, about 3 mm at the lower side and less than 1 mm at two others. We put nothing there: this slab always stands in a stand of ours, whose front edge hides its lower side. The certificate number and the bar code on every label are covered with the empty paper of the label, because fakes copy them. No file keeps a date, a place or the name of a phone, and a test looks for that. The words of the pages and what a screen reader says of a picture name the player and the year, but no maker and no grader. Two pictures of the app (`app-card`, `app-offer`) name them in our own letters, next to a price, as the app does. Everything around the cards is made up: the shop, the show, the buyer, the prices, the table numbers, and that there are more than six of them in the piles on the page with the prices, where the lower ones only show the clear side of their case. The foot of every page says that the six cards are ours and the rest is made up, and that no player, team or company on a card or its label is a partner of ours. Who has rights to what is printed on the cards is open (Q113). No photo of somebody else may be used without a permission. Nothing on the page fades out the edge of a slab, and no window, however wide, cuts what stands on a table. Browser tests look for both.
- The pictures have no version in their name, so a browser keeps them for an hour. An exchanged one is new for everybody after that. An address with a query is not used, because robots.txt keeps robots away from those.
- **Our letters never come in the middle of reading.** Every page asks for them first. When they are not there almost at once, the page keeps the letters of the phone, or Arial made as wide as ours, and has ours the next time (`font-display: optional`, `src/look/inter.css`). Before, a line could break somewhere else while somebody tapped.
- **Known limits:** a picture with a new name can stay "not found" for an hour for somebody who asked the old server during a deploy.

### D48. Public pages that a search engine can read (2026-12-28)

- **Cards, boxes and shows have a page of the web server with their text,** drawn with the classes of the app. The app then takes over with the same answers, so nothing moves and it need not ask again. It counts these answers only while nobody is signed in.
- **The page never says who sells or bids,** because it can stay in a search engine or an archive for years (Q105). Sellers are emptied before anything is handed over, bids are left out, and the tables of a show come only with the app. The lists of copies and tables ask search engines not to quote them.
- A single copy (`/items/{id}`) only has a title and a preview, and cannot be found (Q106). Gone, private, taken down and unknown ones give the same 404. A card that was joined with another one leads to that one.
- The page brings the time of the web server along, so a phone with a wrong clock shows the right hours of a show. When its scripts get lost, it says so after 8 seconds and has a link to load it again.
- A server page uses `<App>` and plain HTML, and no other part of the app. Each one that it used by itself made the build cut the app into other pieces, and every phone loaded 109 kB more. A test holds the sum.
- **The sitemap goes out unpacked,** in parts of 64 kB of the same bytes. Next takes `content-encoding` away and packs again, so one that we pack would be unreadable. The web server ends a connection on which nothing moves for a minute, as the API does.
- **The web server asks the API as a stranger and sends nothing about the visitor.** It keeps an answer for 5 seconds, so what was taken down is gone within 5 seconds. It makes at most 100 requests in 5 seconds, counted when they go out, and one search at a time. After three failures in a row it leaves the API alone for 5 seconds.
- **Robots get 70 of the 100,** so that a search engine which opens many cards leaves a share for people. The tiles of a page need a request of their own, a search. Near the end of a share the searches stop first (at 50 for robots, at 90 for all), because a page without its tiles is better than an error. The log says so once a minute.
- **A web server that is busy itself is no sign that the API is away.** When 200 people open a link at once, it draws pages for seconds and cannot read what the API has answered. So the 0.6 seconds are cut into six steps, between which it looks. When more than 200 pages are on their way, the next ones come without their text, because each one with it takes half a megabyte while it is drawn. The app then loads it. Tried with one processor and 512 MB: of 200 people at the same moment all get the text, and with 1,000 the server stays.
- A page whose answer does not come is the empty page of the app for people, and an error for robots. Otherwise a good page would drop out of a search engine because of one slow answer.
- A 404 counts as gone only when it comes from our API and not from the host.
- **Search engines stay out until somebody says otherwise** (`SEARCH_ENGINES=on`). They may read that a page does not want to be found, or they would never learn of it. While the website is coming soon, no card, box or show can be found, whatever the setting says. One place decides it (`describe.ts`).
- `GET /v1/sitemap` has exactly the cards and boxes whose page has a copy or a public sale of the last 365 days, by the same SQL as the page. It has only ids. It is made once in 10 minutes and sent as the same bytes to everybody.
- **Known limits:** a card that is taken down can stay in the sitemap for 10 to 20 minutes, while its page is gone at once. A crawler that opens more than about 5 cards a second gets some without their tiles, and above 10 a second a 500 for some. Whoever opens made-up addresses with the name of a normal browser uses up the share of the people, and then public pages come without their text. The page of a card whose last copy was sold at a table stays, asks not to be found and says that nobody has one. With payments on, the list moves down when the bids arrive. Whoever has a link in focus with the keys at the moment when the app takes over loses that place.

### D49. Terms and privacy (2026-12-28)

- **A legal text is a file in `apps/web/legal`, whose name is the day from which it holds** (noon UTC). Its first line says when a lawyer has looked at it. The web server does not start with a text that is not finished or calls itself a draft, and CI refuses a change of one whose day has come: a new text is a new file.
- **The phone sends the version whose link the person had in front of them.** When new terms begin while the form is open, the tick is empty again. Nobody is locked out for not agreeing, and nobody agrees to the privacy notice, which is only linked.
- **The app asks for the yes, and the API does not insist on it** (Q111). An account that somebody makes with the app from before the text gets the note like everybody from before.
- A text can have headings, lists, bold and links, and everything else in it is text. What the page would show wrong is refused with the file and the lines, and never with the words. [LAW.md](LAW.md) says for the lawyer what we keep and which rules the software has, and a test compares it with the tables, the numbers and the files.
- The API keeps which version somebody has agreed to and when (`users.terms_agreed`, `terms_agreed_at`). Every new yes is also in `audit_log`, which the app cannot erase. It never goes back to an older one, refuses nobody who has not agreed, and does not know which versions exist. Only the person sees it in the app.
- **Known limits:** a text that says in the middle of a sentence and in small letters that it is a draft is not refused. A new text whose day is already over is not refused either, and the page would say that it held since then. Whether a line ends in the middle of a sentence is a guess, and short lines in small letters below each other are refused too. A phone hears of a new text only with the new version of the app.

### D50. The waitlist (2026-12-28)

D69 has changed what the form asks for, and D70 who sees the people.

- **A table of its own with one row for each email:** whether somebody sells, buys or runs shows, a city or show, and when. No name, no network address, no browser. A second time only adds, and the answer is always the same, so nobody can find out who is on it or change what somebody else has said.
- 1,000 a day from one address, because a whole hall shares one, and 2,000 an hour or 10,000 a day from everybody. The website asks from the phone and not from our web server, so that the API counts people. When the last limit is reached, somebody hears of it (`WaitlistFull`).
- An email goes 365 days after the first time (Q110). Admins see who the people are, in the app and in a file (D70). Each download and each removal is in `audit_log`, without the email.
- A city that begins like a formula is written into the file as a text, so that a spreadsheet calculates nothing.
- The API does not know whether the website is open, and goes on taking emails. A form that is still open on a phone keeps working, the limits hold, and the rows go by themselves.
- **We send no mail by software.** The founder writes once, when the app opens.
- **Known limits:** anybody can type the email of somebody else. A robot with many addresses can fill the list for others, and the form then names the help address. The limits are counted in one process, so a restart begins anew. When the answer to a download gets lost, the app asks again, and the history has two entries. When the script of the form never arrives, the button stays off and nothing next to it says why.

### D51. A test version at Render (founder, 2026-12-28)

- `render.yaml` has all services with their settings, and [RENDER.md](RENDER.md) says what to click. Render asks a person for each secret, and nothing goes online by itself.
- **One button gets a new version ready** (`apps/worker/scripts/set-up.ts`): it migrates, gives the app its password, makes the bucket for the photos, and says in plain words what is not right at Supabase. The founder needs no command line and no Docker for it. It is a job of its own, because only it may know the owner of the tables.
- It gives the password as a hash (RFC 5802), because Supabase writes each change of a user into its log. It asks for at least 24 letters and digits, and changes nothing when the app can sign in already.
- Render starts a service anew when `/health` fails, and not when `/ready` does. A new API cannot reach a database that is away either, and would forget all limits.
- The smallest plan is enough for a test: with 512 MB and half a processor a photo is ready after 4 seconds, and four at once, two of them as large as we take, after 12. For a show it is not (D35).
- The two authorities with which Supabase signs its certificates stand in `render.yaml`. They are public, and one step less can go wrong. **Known limit:** when Supabase takes a third one, nobody can reach the database until somebody adds it.
- A key for news on phones may also come in the usual spelling of base64, so that Render can make it up itself.
- **Nobody needs a mail service or Sentry to try it** (founder, 2026-12-29: the test version first). People sign in with test numbers and fixed codes, and the button makes an account for each number, with the number and an address at example.com confirmed (`TEST_ACCOUNTS`, `packages/providers/src/test-accounts.ts`). Whoever signed in with such a number before that has an account without an address, and the button gives it one. The rules for selling and offers stay as they are. Switching off the confirming of addresses at Supabase was tried, and it does not help: somebody who came with a number still gets a mail. In production the button stops when `TEST_ACCOUNTS` is there. With the accounts it also adds a **Test Show** that is open for two weeks (`packages/db/src/test-show.ts`): without payments offers need one, and only an admin can add a real one.
- **Where nobody sends mails, nobody is asked for an email address** (2026-12-29, `MAIL_CODES=off`). The founder had typed one. Supabase sent its own mail, with a link in place of a code, and the link led to the website and not into the app. Now the sign-in asks for a test number, and the website of the test version is open, so that it leads into the app. Production refuses this setting.
- `SENTRY_DSN` is needed in production only, and no longer in staging. **Known limit:** until it is there, mistakes of the test version are only in the logs at Render, which stay for 7 days.
- **A new job wakes the worker** (`LISTEN` and `NOTIFY` of Postgres, built into pg-boss), and each queue is only asked every 30 seconds in case it has missed one. Before, 37 questions went out every two seconds. Behind the pooler of Supabase that was 13 GB a month without a single user, and the free plan has 5. Now it is 2, and a job starts at once. The worker still takes 9 connections. **Known limits:** when a worker dies in the middle of a job, the next one does it up to 30 seconds later than before, on top of the two or three minutes until the job is free again. And jobs that do nothing get done a fifth slower, at 600 a second instead of 775.
- **The worker waits when the database refuses its password,** and does not end. On a new project it has none until somebody presses the button. A host starts a worker that ends again and again, and after five refusals the pooler of Supabase lets nobody in, the button included. When the tables are older than the code it still ends, so that the version before keeps running.
- **The button waits up to three minutes for the pooler** and always ends with `READY` or `STOPPED` and words. Tried with Supavisor 2.10.6 and the Postgres of Supabase, once by hand. `test/check-render.ts` has a small pooler that locks in the same way (`test/pooler.ts`).

### D52. A picture of any card (2026-12-29)

The founder: sellers can upload any card by taking a picture, graded or not, and no number has to be checked. The pictures should look good. Changes come as small updates.

- **The picture comes first, then what the card is.** "Take a picture" is the first button of the page for selling. Scanning a slab, typing and a list stay.
- **A card without a case gets the same studio picture as a slab:** straight, in the middle of the same stage, in its own shape (upright, on its side, old and narrow, in a sleeve). Nothing that is on the card is ever changed: no scratch, no edge, no print. Since D56 the light of the whole photo is made even, by one rule for all of it. It has a small shadow and no light on its rim, and it says "Raw", so nobody takes it for a slab.
- **The seller always sees the finished picture before it is saved,** and can move its corners. For a slab nobody has to look when the phone is sure, as before. The edge of a card is harder to find, because its print has lines too.
- When nobody has shown the corners and we are not sure, the whole photo shows, as for a slab.
- **A graded card needs its grade and no number any more.** Without a number we cannot see that two people sell the same slab, and the buyer cannot look it up. Its page then has no number and no link to the grader. Migration 0015 loosens the check in the database.
- We keep the photo as it was uploaded for these cards too, with everything around the card on it, so that the corners can be changed later. Only the people of the shop see it. It takes about 1 MB each.
- **Versions** (the founder, 2026-12-29): one number of three parts for the phone and the computer, 1.0.5 now. The last part goes up with each version that goes online, and the founder says when one of the other two changes. It is in `apps/web/src/version.ts`, at the foot of the website, in the menu on a computer and in “Your account”. “What's new” in the app and `CHANGELOG.md` say what each one brought, and a test keeps them together. The API has its own number, 1.5.0 now, because other rules hold for it (`contract.ts`).
- On a computer the menu is a bar on the left. Below 900 pixels it stays at the bottom, where a thumb reaches it.
- **Known limits:** the card has to be named by hand, nothing reads it from the picture. A round corner is only seen on cards of games.

### D53. The dashboard of the owner (2026-12-29)

The founder: a dashboard with all important reporting of the business and of operations, behind a sign-in on the website, and a way to say what should change on phones, on computers, or on both.

- **It is the page for admins, and no second website.** The same sign-in, the same second step, the same rights. A person opens it under "Your account", and on a computer from the menu. All that the page had before is still on it.
- **The business** has the last 7, 30 or 90 days, with today, on the clock of whoever looks, and as many days before them to compare. A sale counts on the day when it was sold, for the price of the card without shipping, and not any more when the money went back. A counteroffer belongs to its offer. What a seller has paid for a card or earned with it is on no page of ours (Q17).
- The numbers are added up when somebody asks. With 100,000 items and 20,000 sales that takes about 0.2 seconds, so there is no new index and no table of sums that could be wrong.
- **Operations** says the same as `GET /status`, from the same query, and how far the photos are.
- **The list of changes** (`app.change_requests`, migration 0016) is in our own database, so whoever works on the app can read it: [RUNBOOK](RUNBOOK.md#changes-that-the-owner-asks-for). Phone and computer are one website. "Phone" means windows below 900 pixels, "Computer" from there on, where the menu is on the left.
- The owner can correct or delete what is new. After that it can only be answered, so that nobody works on something that has changed. The texts are in no log and not in `audit_log`.
- API 1.4.0 has the new routes, all of them only for admins.
- **Known limits:** today is not over, so the present period is a little short next to the one before. Nobody gets news when a change is live: the owner sees it in the list. The charts are for one look at the whole. Whoever wants the exact numbers opens the table below each of them.

### D54. The collection (2026-12-29)

The founder: buyers can upload their collection and publish it for people to see.

- **Everybody with an account can keep cards, without a shop.** The way is that of D52: a picture first, then what the card is. No price, no cost, no question about who can see it. Nobody sees the collection until its owner shows all of it with one button, and it is gone again with one tap. Adding a card needs a confirmed email address and phone number, as selling does: what stands in public is from somebody whom we can reach.
- **A card of a collection is an item like every other one,** private until somebody sells it. So the search, offers, bids, prices, alerts and the limit of the plan do not know it. `items.in_collection_since` says that it is in there, and `users.collection_shown_at` that everybody may look. One rule in SQL (`isInShownCollection()`) decides who sees it, for the page, for admins and for our own check.
- It is a time and no yes or no, because Postgres adds no column with a default to `app.items`: a function of the search takes its rows. Migration 0017 only adds empty columns and one with a default, so the version before runs next to it.
- **Somebody without a shop has a seller account that is no shop** (`seller_accounts.is_shop` = false). The API makes it with the first card. It is in no list and no number of shops, nobody can follow, rate or invite it, and nothing of it can be published (409 `not_a_shop`). To open a shop turns it into one, with all cards. It counts as opened on that day.
- **The public page `/collections/{short name}`** has the name, the short name, and of each card what it is, its grade, its serial number and its front and back. It never has the number of the slab as a text, a price, a date or another photo. Its pages follow one another by the id of a card, because a time would say when somebody got it. When a card is for sale too, the page says so and leads to the page with the price. Coming soon does not count as that.
- Only the owner of a shop decides what is in the collection. It is under their name, and staff have one of their own. Without a shop a card cannot be taken out (409 `not_a_shop`), because nobody would find it again: it can be deleted. Only one with an offer is the other way round (D57).
- **A card can be private and seen by everybody at once:** not for sale, and in a collection that is shown. `isShownInCollection` in the answer of an item says so, to staff too. The app then never says “Only my shop”. Whoever takes such a card down is asked whether it leaves the collection as well.
- A collection stays shown when its last card is sold or deleted. The page says so, and has the button to hide it.
- A card of a collection and its owner can be reported like a card for sale and like everybody. An admin sees what everybody saw, and not the number of the slab. What we take down is gone from the collection too. When we put it back, it shows again, if its owner still has it in there. Somebody who is locked out has no page.
- **A slab that we have taken down does not come back as another card** (as in D34). The API refuses to put its number into a collection (409 `removed`), also into a hidden one. Another card of the same person that has the number already stays in their own list, and nobody else sees it until we take the removal back.
- 1,000 cards for each person (`collections.cards`). The sitemap has at most 4,000 collections, and in exchange 41,000 cards.
- API 1.5.0.
- **Known limits:** the number on the label of a slab can be read in its picture, and the app says so before somebody shows the collection. Whoever has a link to a photo open can use it for up to an hour after the collection is hidden. The web server keeps the page for 5 seconds, and the sitemap the name for up to 20 minutes. A search engine that has read the page forgets it later, on its own time. People who work for a shop see the cards of its owner's collection in the inventory. The same slab for sale here and in a collection there makes no report, because people forget to take out what they have sold, but a copied photo does. A card without a number, and a slab whose owner left the number out, can be added again after we have taken it down, as for sale. Without a connection somebody without a shop can add cards, and not look at the others.
- People can make offers for the cards since D57. Until then nobody could.

### D55. Buyer and seller (2026-12-29)

The founder: a small color chip next to the logo says whether somebody is a buyer or a seller, and people switch between the two as quickly as at Whatnot.

- **One account does both, as before.** A side changes what the app puts in front: the menu, and the page where it begins. It changes nothing that somebody may do, so the API and the database do not know it. Every address opens on both sides, and no page changes the side by itself.
- **The chip** says "Buyer" in blue or "Seller" in green, with the word and never with the colour alone. On a computer it is next to the name in the menu. The menu is 256 pixels wide, so that a logo and the chip stand in one line. On a phone it is next to the bell and the person, and on Home and Show beside the logo, which only these two have there. "Your account" has it as a line. Two taps change the side, also without a connection.
- **A buyer begins at Home** (D77): after the switch, and with a new account that was on the way to nothing else. The start address of the installed app is still All cards. **A seller with a shop has a Home of their own and begins there** (D81), and one without a shop begins at Sell.
- **On a phone other things can need its room.** Below 480 pixels it goes away while something waits to be sent, because the row would get a second line and the cards would move under the finger. Below 400 it goes away while somebody types a search, so that they see their words. The line in "Your account" is always there.
- **The menu** (`side.ts`) has five entries on each side of a phone. Buyers: Home, Cards, Show, Watching, Collection. Sellers: Home, Inventory, Booths, Deals, Cards, where Booths are their own. Their page Sell is behind "Add a card" on Home (D81). A seller without a shop has Sell, Deals, Show, Watching, Cards. Strangers: Home, Cards, Show, Sell, Watching, and the web server draws this one for everybody. On a computer buyers have Deals as well, and sellers the collection. On a phone what waits stands on Home, which leads to Deals (D77), and "Your account" has both pages. The number of what waits is at Home for a buyer and at Deals for a seller.
- **At first** whoever has a shop is a seller, and everybody else a buyer. The app keeps only a choice that says something else, for this person on this phone, until the sign-out. So whoever opens a shop, or joins the team of one, is a seller from then on.
- The page "Choose your name" asks what somebody wants to do first. Sellers then begin at "Sell", unless they were on the way to something else. The person at the top of a page only means signing in, so that does not count.
- **Known limits:** a second phone does not know what was chosen on the first. Whoever is signed in and loads a public page sees the menu of a stranger for a moment, until the app is there. On a small phone the example in the search field ends with three dots, and so does a long search once somebody has left the field.

### D56. Clearer pictures of cards (2026-12-29)

The founder, after photographing a real card in a sleeve and a toploader, in the hand and with the light of the phone on: "I think the rendering of the card is not perfect." A lamp covered the number, a strip of plastic and desk was in the picture, and black was grey.

- **The light is made even** (`light.ts`), for cards and slabs. Three things are taken back, each with a limit: the grey veil that plastic or a flash lays over all of it (the same amount for all colours, 6% at most), too little light (1.45 times at most), and the colour of the lamp (8% at most, and only when the light and the dark greys of the card say the same).
- Up to the white of the card light is given evenly, and beyond it less and less. So the place that a lamp has burnt out does not grow, and what was not burnt out does not become so. A test counts it.
- **It is one rule for the value of a pixel, wherever it is on the card.** So no scratch, dent, print line, crooked border or worn corner can go. A test draws scratches on five grounds and measures that they are seen as well as before.
- **The card itself is cut out, and not its sleeve or toploader** (`find-card.ts`). An outline further inside only counts when all four sides are well seen, it has the shape of a card, and the ground goes on behind the band around it, because plastic is clear. In doubt the outer one stays: the border of a card is never to be cut away. A card without a case is cut a hair (0.1 mm) inside of its edge.
- **A light that covers a part of the card** is found on the phone. The app says where it is, and offers a second photo of the same side. Both are lined up by the print, and only the covered places with their halo are filled with what the second photo shows there (`fill.ts`). **No pixel is made up: each one comes from one of the two photos of this card.** Nobody has to do it, and whoever leaves the second photo, also with the X or the back button, still has the first one. All of it happens on the phone, and one photo goes out as before.
- **The second photo is refused, and the first one stays,** when it shows another card, when it does not fit, when its print is much softer (`blurred`), when all of one colour has become another one, as on another version of the card with a gold border instead of a pink one (`other_colours`), and when light or a finger is over the same place (`same_place`). A lamp counts there from 205 of 255 on, also when it burns nothing out. Below that its light only makes the card paler: then the place is filled, and the app says that some light is still there. It says “The light is gone” only when the finished picture shows none.
- While a photo of a card is taken, the light of the phone is off.
- **The phone shows the same picture as the server makes**, from the same code (`stage.ts`): light, edge, place and shadow. A browser test compares the two.
- **The stage** is one light grey without steps, with a softer shadow, and a card is as wide on it as a slab. Pictures that are there already stay as they are. "Set the corners" makes one again with all of this.

How often all four corners were within 0.6 mm, on 416 drawn photos (96 of them with real print), without anybody's help:

| The card lies | Before | Now |
| --- | --- | --- |
| on a table or a full desk | 39 of 146 | 137 of 146 |
| on a table that has nearly the colour of its border | 4 of 36 | 30 of 36 |
| in a toploader | 0 of 74 | 71 of 74 |
| in a sleeve | 0 of 80 | 56 of 80 |
| in a sleeve and a toploader | 0 of 80 | 61 of 80 |

Where it is not right, nearly always a little of the shadow or of the sleeve is left. A border was cut 19 times before and 7 times now. Of these 7 the engine was sure of none, and on the phone the seller sees every picture first. Both photos of the founder are right to 0.3 mm.

**When it could be a sleeve or a toploader, the engine is not sure** (`couldBeCase`): the ground goes on behind the outline, or both sides of it look the same and there is a second line close inside, or its form is not quite that of a card. The server then shows the whole photo and asks for the corners. On 672 drawn photos, 120 of them new ones with hard borders, 505 were right and sure, as before (506). Sure and wrong were 61, and are 16 now. In each of these a strip of plastic or shadow was left, and nothing of a card was cut.

The limits were set with these same photos. On 136 new drawn ones, which were only measured, it was 15 before and 118 now, and no border was cut (2 before).

What came of a second photo, on 13 cards (9 of them real print). The lights, the blur and all else were put on by our own code:

| The second photo | Before | Now |
| --- | --- | --- |
| is good, also warm, dark or with stronger colours: filled | 180 of 187 | 186 of 187 |
| is good, and the rainbow of the foil has moved: filled | 24 of 24 | 24 of 24 |
| shows another card: refused | 19 of 19 | 19 of 19 |
| shows another version of the card: refused | 1 of 37 | 37 of 37 |
| is blurred by 3 pixels and more: refused | 33 of 78 | 78 of 78 |
| has a lamp at the same place, from 200 to 255: refused, or light is said to be left | 26 of 104 | 102 of 104 |
| has a pale sheen there: the same | 2 of 59 | 58 of 59 |
| has a finger there: refused | 0 of 13 | 13 of 13 |

**Known limits:**

- **A border with the colour of the ground, in a case:** a white one in a sleeve on a white table was right in 0 of 12 photos, a black one in a sleeve on a black table in 0 of 12, a black one in a toploader on a dark desk in 2 of 12, and in a sleeve and a toploader in the hand in 2 of 12. The numbers above do not hold for them. Except for one white one in the hand the engine was sure of none that was wrong. On the phone the seller sees the strip and sets the corners.
- On a plain table a sleeve often stays in the picture, because its shape is nearly that of the card and nothing shows through it. In the hand and on a full desk it goes.
- When the border of a card has exactly the colour of the table and no shadow, only the frame of the print can be seen. Then it can propose the frame, and somebody has to set the corners.
- A light that only makes the card paler is not found, and its haze stays. A second photo helps with places that are burnt out.
- On a foil card the filled place has the rainbow of the second photo. When nearly all of a foil has another colour on it, the second photo is refused like another version of the card.
- A finger that covers the burnt place and nothing around it cannot be told from print, nor can a weak light over white print. Two versions that differ only a little in colour are taken for the same card.
- **The second photo takes time:** 1.5 to 2 seconds in a browser on our computer, from the choice of the file to the answer, and about 5 when that browser gets only a quarter of the time, as on a slow phone. We wanted 2. A good first photo takes about 4 there. The page says that it is looking, and its buttons are off. Measure it on a real older phone, and when it is as slow there, look for the card and compare the two photos at a smaller size.
- It was only tried with lights that we put on photos ourselves, not yet with two real photos of one card, nor on a real phone.
- **The darker a photo, the less light it gets back**, because a black card looks the same: at half the light nearly all of it, at 0.4 about half, and at 0.28 nothing. Such a picture stays nearly black. When nothing on the whole photo is light, the app says “The photo is dark. More light helps.” The server has no such warning.
- Old yellow paper stays yellow: nothing tells it from a warm lamp for sure.
- The numbers come from two photos of one real card. Look at the limits again when there are more.

### D57. Offers for a card of a collection (2026-12-29)

The founder, asked whether people may make an offer for a card that is only shown in a collection (Q116): "Yes, allow offers".

- **It is an offer like one at the table, with a mark:** `offers.in_collection`. No third channel: the frozen contract (D38) forbids a new value of `Offer.channel`, and the version before would answer `GET /deals` with an error. As `booth` it can have no shipping and no payment card, and the database refuses to make it one online. So nothing can take money or a fee for it, also with payments on.
- **The owner needs no shop.** Offers, conversations and news read what keeps their collection too (`answersFor()`, `answererOf()`). Nothing else for sellers opens for them. In a shop with staff these offers are answered like all others of the shop.
- **Times:** 2 days to answer, and again after each other price (`collectionOfferMinutes`). After a yes the card is held for 7 days (`collectionHoldMinutes`), because the two have to agree, pay, and meet or send it.
- **The two arrange the payment and the handover themselves,** in the conversation that every offer has. The app says before the offer, before the yes and during the hold that the money does not go through the app and that we do not hold it. It asks for no address.
- **Either side can end the hold.** The owner says when it is done (`POST /reservations/{id}/done`). The hold ends as `sold`, the item is `completed`, and so it leaves the collection. The buyer gets the news that the hold is over.
- **The owner can say it late too.** After the 7 days the card takes offers again, but a parcel can need longer. So `done` still works while nobody else has the card and it is not for sale, as at a table, where a buyer who comes late can still buy it with their offer. `Offer.canBeDone` says whether it works. Offers of others for the card end with it.
- **It makes no row in `sales`.** What two people have agreed on is no proof that anybody has paid. So no sold price, report, rating or number of sales knows it. The dashboard counts it as an offer. A shop that wants it in its books taps "Sold" in the inventory, as always. The app says so before "It is done", because nobody can add the sale afterwards. The page of the card then leads to the offer and not to the sales (`Item.handedOverOfferId`).
- **An admin who has agreed on such a card, as the buyer or for the owner, cannot decide about it** (D34), also when the hold is over. There is no sale that would say it, so their offer does.
- **On from the start, for all or for one card off** (`users` and `items`, `collection_offers_off_at`). Only the owner has these switches. The sheet that shows a collection says that people can make offers.
- **One rule in SQL, `allowsOffers()`,** decides for the public page, a new offer, an answer, and which open offers end. They end when the owner hides the collection, switches offers off, takes the card out or puts it up for sale, and when we take it down, also when it was another card with the same number. A hold goes on, as everywhere. Whoever is locked out can be given no yes.
- To switch offers off or to hide the collection locks all its cards, and not only those with an offer. Otherwise an offer that is being saved at that moment would stay open.
- **Nothing about it is public.** The page only has `takesOffers`, and the refusal is 409 `no_offers`: the same for "off", "on hold" and "coming soon", so nobody learns that somebody has agreed on a card. A price that a shop has for a card that is not for sale is not told either: an offer above it is not refused.
- What is for sale goes the way that exists (409 `for_sale`). The app says `inCollection` with the offer and the API never guesses it: a card can leave the shop while somebody types, and they would not have read that they arrange it themselves.
- **A card with an offer can be taken out of the collection without a shop,** because it cannot be deleted (D23). Both sides still find the offer. The card is then in no list, until its owner opens a shop. Until then it does not count as another card with the same number either. Whoever works in the shop of the owner cannot take a card out, and reads that only the owner can.
- Migration 0018 only adds. The version before reads such an offer as one at the table: it holds for 30 minutes, ends at the next change of the card, and an owner without a shop does not see it. An app from before has the words for the table, and its button "Sold" is refused without a shop. API 1.7.0.
- **Known limits:** nobody can report a problem with such a deal as with an online sale, and there are no ratings for it: people can report the other person and each message, and the card only while the collection shows it, so not once it is done. Nothing reminds the two before the 7 days are over. Then the card is free again, and only a new offer holds it. When the two cannot write to each other any more, the hold goes on, and the app says that they can end it (`Offer.canWrite`). The page of the card does not know that somebody has an open offer for it already, and says it when they send another one. Putting up many cards for sale at once ends their offers without a question. Collections that were shown before this version take offers too, although their owners have not read the new sentence, so the news about the version says it.

### D58. Sold prices on an own card (2026-12-29)

From the founder's list of eight features (Past sales).

- Whoever has a card sees what the same card in the same saved grade sold for, also while nobody else sees it, in a shop and in a collection. `GET /v1/items/{itemId}/comps` takes the card and the grade from the saved item and reads only the view of public sales (D32). So sales at a table never count, and the page says so. A raw card counts only raw ones.
- A slab without a grade, a card without a name and a box have no prices.
- A card that only one seller has typed in has a row of its own. The API looks for the shared card with the same number, or the one that it was joined to, and never uses that of another player. The answer names only the seller's own card, and never says that there is another one.
- Both lists of sold prices say how many sales there are and where they come from. We suggest no price.
- API 1.6.0.
- **Known limit:** while nobody can pay online there are no such sales, and people mostly see the two links to other sites.

### D59. Look up any slab (2026-12-29)

From the founder's list of eight features (Scan to look up). The part of the list that describes this page in detail did not reach us.

- **The page `/look-up` is for everybody, also without an account.** It reads the code of a slab with the camera, from a photo or as a typed number, and shows the number, the grader and a link to the record of the grader. It makes no item, and the number is never sent to our API.
- It is a page of its own and no part of the scanner, which needs a shop and always ends in a new item. Both use the same camera, reader and rules. So a code that is none of a slab shows nothing here too, and is never opened, kept or sent.
- **It never says that a slab is real.** Below the link stands that a number that fits is no proof, because fakes copy real numbers.
- A number without a grader asks for it each time. In a hall the next slab can be from anybody.
- The last result stays in this tab until "Look up another", because an iPhone can throw the app away while somebody reads the page of the grader. Whoever goes on in the app and comes back begins with the camera. It is not in the address, and what is read back has to be a number that this grader can have.
- A slab is remembered by its number without the hyphen and the zeros in front, because the barcode of SGC has no hyphen. So it does not open again while it still lies there, here and in the scanner.
- SGC has no page for each slab, only a form. So its number can be copied, here, on the page of a card and beside the fields of a seller.
- **Known limits:** the record itself needs a connection. A barcode with 7 to 13 digits that is on something else can look like the number of a slab, and then the grader does not know it. Nobody has tried it on real slabs of each grader yet.

### D60. A picture on white for other stores (2026-12-29)

From the founder's list of eight features (Slab capture). Other stores want a photo on a white ground.

- A button on the page of an own card makes its front or back again on white: a JPEG of 1440 x 2200 pixels with at most 450 kB, drawn from the kept original with the known corners. What buyers see stays as it is. It works on hold and after a sale too, and in My collection.
- The file is in `white/` of the storage, and no table knows of it. It goes after 3 hours, or at once when the photo is deleted or its picture is made again. It is in no backup.
- Its link works for up to an hour, and goes from the page when the photo has another picture.
- The first ten of each shop come before the eleventh of any, as with other photos. All jobs of the worker together open two photos at once.
- API 1.8.0, no migration, one new queue (`photos.white`).

### D61. Trying real photos of slabs (2026-12-29)

- `apps/worker/scripts/rate-photos.ts` sends a folder of photos through the same way as the worker, on a computer without a server or a key. It says for each grader how many were cut out for sure, how many ask for the corners, and which numbers were read. Photos and results stay outside of the repository, and the command refuses a folder in there.
- A number counts as wrong only when the app itself would call it another number. Any other number that was read stands in a column of its own, because it can belong to the slab next to it, a sticker or a longer code.
- Whether a sure outline is right only a person can say, so they tick it on a page with all pictures.
- The limits of the finder do not change here. They change later, from these numbers, in an update of their own.

### D62. No answer of a grader is saved without a written permission (2026-12-29)

- Nobody on this project has read the agreement of PSA (Q3), so the careful rule is: save nothing until a grader has allowed it in writing.
- `graderAnswersKept` in `business.ts` lists the graders that have. It is empty. The worker does not start with a grader that is not in it, and the job that checks certificates then looks for no number and makes and counts no call.
- PSA cannot be put in the list at all, and the table refuses its answers too (`cert_lookups_no_psa`, migration 0019). Once PSA has allowed it in writing, one change does both: it adds PSA to the list and has the migration that takes the rule away. The two belong together, because Postgres writes each row that it refuses into its own log.
- SGC belongs to the same company as PSA. The empty list alone stops it.

### D63. What a card or a box sold for over time (2026-12-29)

From the founder's list of eight features. Only the data, no page yet.

- `GET /v1/cards/{cardId}/sales-history` and `GET /v1/boxes/{boxId}/sales-history` say what was paid in the last 30 days, 90 days or year. They read only the view of public sales (D32), so sales at a table never count. A card needs a grade, or raw, so two grades never mix. There is no average.
- No sale has an id or a time. The days are whole days in UTC, today included.
- Within one day the sales come by price, so the history itself does not tell which was first. The last sale is therefore the highest price of the newest day.
- At most 500 points (`comps.historyPoints`). The number of sales, the highest, the lowest and the last price are about all of them. `leftOut` says how many are missing: the older ones, and of the oldest day the lowest prices.
- **Known limit:** the list of sold prices of a card (`/comps`) and the last price of the market page still go by time. So the order within a day can be read there, and for the same day the market page can name another last price than the history. A page shows only one of the two.
- API 1.9.0, no migration.

### D64. After looking up a slab: add it to the shop, and what it sold for (2026-12-29)

From the founder's list of eight features (Scan to look up).

- "Add to my shop" on /look-up passes the grader and the number to the scanner. They stay in this tab only, for one hour, and are given once. What is read back has to be a number that this grader can have. Only one slab waits: looking up another one forgets it.
- A slab gets into the shop only when somebody says so. Enter saves it only after a grade was chosen or something was typed, a held key never saves, and taps count half a second after it has opened, because the number pad appears where "Add to my shop" was.
- The slab of a visitor belongs to the first person who signs in there, and nobody after them sees it.
- The scanner opens it only at its start, when nothing else can be open (D44), and never for boxes. The camera stays away until it is dealt with.
- Looking up alone still sends the number to nobody (D59). Once it is in the scanner, the API is asked whether the shop has it, as for every slab there.
- The code of a slab does not say which card it is, so the person says it. Our list only has cards that sellers have published, so there is a second way: typed words, which stay on the page and are not sent to us or saved. Grades are never mixed.
- The words and links for eBay and Fanatics Collect are built in `packages/domain`, for the API and the app. The app cannot read the setting `comps.sites`, so a test compares the two lists: whoever removes a site there also removes it from `SOLD_SITES`.
- Known limit: whoever also types the grade into the field gets the number twice in the words ("PSA 10 10").

### D65. The line with cards that sold lately (2026-12-29)

- On All cards, below the rows that fill the screen, up to 20 completed online sales: card, grade, price and day, and "up" or "down" against the sale before it of the same card in the same grade. A raw card has neither, because nobody knows its condition.
- It says "Sold lately" and not "Just sold": a sale is public only after the card has arrived and 48 hours are over. It never names a buyer.
- It shows only while people can pay online and from 10 sales in 30 days on (`feed.bar` in `business.ts`), and not while somebody searches or filters. With fewer sales it would look as if nobody buys here. While payments are off the app does not ask for it.
- Known limit: when the same card in the same grade sells twice on one day, the earlier price tells which one was paid first. The list of sold prices of a card tells that too (D63).
- API 1.10.0, no migration.

### D66. The chart in "Sold prices" (2026-12-29)

From the founder's list of eight features. It shows the data of D63.

- One dot for each sale, for one grade. With all grades it is about the one with the most sales in the last year, and says so only when that one has more than each of the others. A slab without a grade has no chart. There is no average and no trend in words.
- **The line goes through the highest sale of each day, from 5 days on** (since 2026-12-30, before that through every dot from 5 sales on). Nobody knows which sale of a day was first, so a line through all of them went up and down within one day for no reason. The highest one is what the last sale takes too (D63), so somebody has paid every price on the line. With fewer days there are only the dots.
- Without a sale nothing is different and nothing more is asked for. The page of all copies decides alone whether there is a chart, by the sales of each grade that it has loaded. The page of a card learns it from the list, when somebody opens the panel. A box without a sale has no panel, because there are no links to other sites for it.
- After a tap on another range the old numbers go after 0.3 seconds, and then the panel waits as every other page does.
- The last sale is the highest price of the newest day (D63). So the line "Last sold for" in Bids is gone, and one page never says two last prices.
- Days are days in UTC and read the same on every clock.
- What the charts of the app share is in `parts/chart-parts.tsx` and `look/chart.css`. They load with a chart and not with the first page.
- **Known limits:** two sales of one day at the same price lie on each other, and only the number and the table show both. The page for looking up a slab and the page of an own card have the list without a chart.

### D67. Check with the grader, switched off (2026-12-29)

- `POST /v1/items/{itemId}/cert-check` asks a grader once about the saved number of an own slab, for the people of a shop. No grader is connected (Q3): the list in `apps/api/src/main.ts` is empty, so `graderChecks` in `GET /v1/settings` is empty too, and the app shows no button.
- **Nothing of an answer is kept:** not in a table, a job, a log line or an error report, and on the phone only as long as the page is open. So this check does not need a grader to be in `graderAnswersKept` (D62). What a grader throws is replaced by an error of ours, because it can have a part of the answer in it.
- The API and the worker share one count of 25 calls a day for each grader, and a call counts before it is made. One person has 5 checks at once and then one more about every 5 hours, so up to 9 in 24 hours. So the app never sends one again by itself.
- An answer that we cannot read, or none within 8 seconds, is 503 `grader_unavailable`. A busy database of ours stays 503 `unavailable`, so the app never names PSA for a fault of ours.
- The app shows an answer only when it was compared with the grade on the page. Otherwise it loads the card again. Below each answer it says that a real number can be on a fake slab, and a number that fits has no green tick.
- API 1.11.0, no migration.
- **Before it is switched on:** the written yes of PSA, an adapter for its API, a look at the privacy page because the number goes to PSA, and a limit for each shop or a smaller one for each person, because three people can use up the 25 of everybody.

### D68. The website without small print (2026-12-29)

- The founder asked to take the small print off the website. Gone are the lines at the foot of every page about the pictures ("The six cards in our pictures are our own ..."), the version, and the grey notes on the pages for sellers and for buyers. The foot is one row of links.
- "Open the app" is one of these links while the website says "coming soon", for whoever tests the app. The version stands in the app, under "What is new".
- What stays: that the prices are planned and that paying online comes later, because people read the prices as an offer. On the waitlist: what we do with the email address, for how long, and the age.
- **For the lawyer:** whether the pictures need a line again that no player, team or company on a card is a partner of ours (Q113).

### D69. A shorter waitlist (2026-12-29)

The founder wants it to be easier to join: an email, which is needed, a phone number, which is not, everything in the middle, and "18+".

- **The form has two fields and one button.** The ticks for selling, buying and running shows are gone, and so is the city or show. The links from the pages for sellers and buyers no longer set a tick. The picture is gone too, so that the form is in the middle on every screen.
- **The table keeps its columns**, and what people have said before stays in the file. The API still takes the old answers, because a page that was open before the update sends them.
- **A phone number is one of the United States**, however it is typed. In the database it is +12025550100, and in the file (202) 555-0100, because a spreadsheet reads a + as a formula. A second time only adds a number that was missing, so nobody can change that of somebody else.
- **One sentence below the button** says 18+, what we use both for, and for how long. How to leave the list is said after joining.
- **We send no text messages by software.** Before the founder writes any, the question to the lawyer in Q109 needs an answer.

### D70. The founder sees who the people are (2026-12-29)

The founder, who owns Dealt Cards, wants to see all users in the dashboard, above all who has joined the waitlist. Before that an admin saw only numbers and could open a person by their short name. That was a rule of our own (D50), and it is gone.

- **Admins with their second step see the email and the phone number** of everybody on the waitlist and of everybody with an account: the newest 5 on the dashboard, two lists with a search, and the page of a person. Nobody else sees them: no buyer, no seller, nobody who works for a shop and no public page. The app now says "Other buyers and sellers do not see it" where it said "Nobody else".
- **Looking at the lists is not written into the history.** Only the founder and whom they choose can, on most days they do, and a line for each look would hide what matters there. The download of the file is still in it, because a file leaves the app, and nobody can take it back or delete it after a year. So is each person who is taken off the waitlist.
- **What an admin searches is never in an address.** It can be an email, and servers between us write addresses into their logs. So both searches are a POST that changes nothing, and the page keeps the words only in its memory. No log of ours has them.
- **The search reads a name as everybody can type it:** O'Neal finds O’Neal, and Nunez finds Nuñez. Whoever has just the short name that was typed stands at the top, because others can have it as a part of theirs. It begins with the search key or Enter, like the search over all cards.
- "Has an account" means that somebody with an account has confirmed the same email. Nobody has checked the emails on the waitlist.
- "Cards for sale" is what everybody finds, so a shop that is locked has 0.
- **Known limits:** when somebody takes over the account of an admin, nobody can say whose email they have looked at, so the [RUNBOOK](RUNBOOK.md#an-admin-account-was-taken-over) takes all of them. A search looks at every row. With 50,000 people it took half a second, and an index would need a migration.
- **For the lawyer:** the privacy notice has to say that we see this (question 15 in [LAW.md](LAW.md)).
- API 1.13.0, no migration.

### D71. Booth, and not table (2026-12-29)

The founder has compared the app with their own design and said yes to three changes. The older decisions keep their words.

- **One word for the place of a seller: "Booth".** The app said "Booths" in one menu, "Tables" in the other, and "Table 214" on every card. Now it says "Booth" wherever a person reads it: lists, cards, deals, refusals, news, the sign with the QR code, the pages for admins, the website and the document of the API. The seller has "Booths" in the menu. The page is "My booths", and so is its line under "Your account", because the page of a show has "All booths". The menu of somebody who buys has "Show" for them since D79.
- **The booths of a show stand in columns**, two from about 700 px on as they fit, and three on a large computer, each of them read from the top to the bottom. They have no box since D74. The whole line opens the booth.
- **The number is large and the seller beside it is small**, because people look for "214" in a list of hundreds.
- **What stays:** the addresses (`/seller/tables`, `/booths/...`), the names in the API (`tableNumber`, `table_taken`), the columns of the database and of a file, and the names in the code. So old links, printed QR codes and an app that was open before the update keep working. API 1.13.0, no migration.
- **Whoever types is understood with both words:** "Booth 214", "booth #214", "Table 214" and "214" are all 214, and the field to find a booth takes both too. A place with a name keeps the words of its seller: "Hall 2, Table 14" stays as it is, and the app puts no "Booth" before it. To see whether two sellers are at one booth, the app leaves out the words in front: "North 5" and "Booth North 5" are the same place, and so are "12-A", "12A" and "Booth number 12-A".
- What was written before keeps its words: news that is stored, and "What is new".
- A test reads every text in the code and fails when "table" comes back for the place of a seller (`apps/web/test/booth-word.test.ts`). It has a list of the texts that may say it, each with the reason.
- All pictures of the website say "Booth" since D74.

### D72. The door for the team (2026-12-29)

The founder wants a way to the dashboard on our own domain, for whoever has an email address of the company. Until now somebody had to know the address `/admin`, and a person at the database made each admin.

- **`/portal` is the door:** "Sign in with Microsoft" with the work email, and a phone number as the other way. Whoever is on the team goes straight on to the dashboard. Everybody else reads that this login is not on the team, and nothing about who is.
- **Who gets the rights of an admin by themselves:** somebody whose sign-in on this phone came from Microsoft, whose email address Supabase Auth has confirmed, whose address at Microsoft is the same one, for which Microsoft stands up (the claim `xms_edov`), and whose address ends in exactly the domain of the setting `TEAM_EMAIL_DOMAIN`. No domain below it, and nothing that only looks like it. All of it is from the signed token and from Supabase, never from what a person or a browser can write. Without the setting nobody gets anything, and all is as before.
- **First the second step, and then the rights.** The same sign-in has to have both, Microsoft and the code of an authenticator app, before somebody is on the team. So a new colleague sets the app up at the door, and is on the team after that. The rights also count only with the second factor (D34), at each sign-in. Signing in with Microsoft does not replace it, also when Microsoft has asked for a code of its own.
- **It is written down once,** in the history with "how", and the others on the team read in the app who is new. It is not sent to phones, because names never are.
- **"Your team" on the dashboard** has everybody with the rights, since when, and whether their second step is set up. An admin takes somebody off after a question. It counts with their next request, and signing in to this account again does not bring the rights back, because the database keeps the day. "Let them in again" does. **It holds for the account and not for the person:** an admin who was made by hand, with a phone number or a private email, has a second account as soon as they sign in with Microsoft, and that one can join. No code can know that the two are one person. So the list knows who came from Microsoft, the question says it for everybody else, and the RUNBOOK closes the account at Microsoft first. Nobody takes off themselves, or the last one whose second step works. Taking somebody off sends us the report `AdminAlarm`, as locking an admin out does: otherwise a thief would have a quiet way to be alone.

**The guard in the database is no longer as strict, and that is on purpose.** Since M7 the app itself could make nobody an admin, whatever its code did (migration 0010). Now it can, in two cases that the database checks itself (migration 0021): the tables of Supabase Auth say that Microsoft has named this person by the same address and stands up for it, or the person was an admin before. The app cannot write either of the two. So whoever has the keys of the app still makes no admin out of any other account, but they could let in somebody again who was taken off.

**Can somebody get in over an account that is not theirs?** Supabase Auth makes one account out of two sign-ins with the same confirmed address. We have tried what that means with the real server (v2.200.0) and a stand-in for Microsoft:

| Who | What happens |
| --- | --- |
| Somebody signs up with an address of ours and never confirms it, and then its owner comes with Microsoft | The owner gets the account. The password of the other one is gone |
| Somebody had the address before, and their old phone is still signed in with a code by mail | The old phone gets no rights: its sign-in did not come from Microsoft, although its next token names Microsoft too. When the new owner comes in, every other sign-in of the account ends before the rights are there |
| Somebody had the address before, and can still sign in to the account with a phone number or a password of their own | They get no rights, because they do not come from Microsoft. Once the owner has set up their authenticator app, the other one has no code for the account. When the other one is quicker and sets up an app of their own, the owner has no code, and nobody gets any rights until a person has found out whose it is |
| Microsoft names an address that it does not stand up for (`xms_edov` is false) | Supabase refuses the sign-in |
| **The app at Microsoft does not send `xms_edov`** | Nobody gets the rights of an admin. **But Supabase believes every address:** whoever can give a user in our directory the address of a customer then gets into the account of that customer |
| Somebody follows a link with a code of a thief | Nothing. The code is good only in the tab where the sign-in began, once, and for a few minutes |
| Somebody follows a link to our sign-in at Supabase that a stranger has put together without a challenge | Supabase sends their own tokens back in the address. `/portal` does not read them and takes them out of the address at once, so that nobody copies them to somebody else |

**For the rights our code and the database check what Microsoft says,** so a mistake in the setup makes nobody an admin. `xms_edov` also keeps other companies out, because as far as we know only one directory at Microsoft can have our domain. For the accounts of customers no code of ours can check anything, because Supabase signs people in without asking us. What protects those stands at Microsoft and at Supabase: `xms_edov` is switched on, and the app at Microsoft is only for our own directory. The address of the directory at Supabase alone is not enough: it decides where the button leads, but Supabase also takes a token of another directory that somebody sends to it directly. How to look is in the [RUNBOOK](RUNBOOK.md#the-door-for-the-team).

- **Known limits:**
  - Whoever has a mailbox of the company can see the email and the phone number of everybody, once they have set up their second step. So only people who may see that get a mailbox.
  - Whoever is taken off and has a second account can join with that, as long as they can sign in at Microsoft.
  - On other pages than `/portal` the tokens of such a link by a stranger would stay in the address. Whoever has made the link does not get them.
  - A mailbox that is closed takes no rights away. Somebody on the team has to take them off, and an address should never be given to a second person.
  - Who is still in the company is only looked at when somebody signs in with Microsoft, and not again after that.
- Supabase forgets a sign-in after five minutes at Microsoft, and then also that it began at `/portal`: it sends people to the start of the website. So the web server sends whoever comes there with such a mistake on to `/portal`, which says that it took too long.
- **Not tried:** a real Microsoft account and a hosted Supabase project. The migration ran on Supabase's own Postgres with its roles.
- API 1.14.0, which only grew. Migration 0021 adds one column, and remembers who was taken off before.

### D73. Testing mode (2026-12-30)

The founder wants to try every feature as a buyer or as a seller, without a customer seeing any of it. So the dashboard has "Be a buyer" and "Be a seller". One tap, and the whole app is used as that test person, with an example shop and a show that is always on.

- **The test world is a second database in the same Postgres, and the same routes a second time on top of it.** We did not mark test rows in the real tables: about 40 places would have to ask for the mark, and one that is forgotten is seen by customers. Postgres cannot ask one database from another, so nothing can cross, also not in code that somebody writes next year.
- **No second sign-in.** The app goes on with the sign-in of the admin and says in the address of each request which test person they are. In front of every test route stands the check of the dashboard: a real admin, active, with the second step of the last 12 hours, and only as one of their own two people. Whoever is taken off the team is out with the next request.
- **Nothing gets out:** no payments, no grader, no messages to phones, no alarms for a person. Photos are in a folder of their own, which is in no backup.
- **Each connection of the test world asks in which database it is** and gives up anywhere else, in case a pooler does not look at the name.
- **The real app does not need it.** When the test database is missing, too old or away, only testing says that it is not possible now, and a deploy goes on.
- **The team shares one test world,** with one show. Each admin has a buyer and a shop with nine example cards of their own, and around them are neighbors and a crowd for the whole team (D80). Nobody runs that show, so each start from the dashboard says yes to the booth of the shop again, also after "Change booth" or "Leave".

**In the app** (`apps/web/src/world.ts`):

- **A page belongs to one person and one world for as long as it lives.** Whoever begins, changes the person or stops gets a new page, and every other tab follows. So a late answer or a late tap still goes to the world that it was about.
- **Nothing that is typed and not saved is lost without a question,** neither here nor in another tab. A tab where somebody stays keeps its own world until nothing is unsaved there.
- **The test people have a room of their own on the phone:** the same things under other names. Nothing of the admin is cleaned away or read there, and what they have not sent yet waits until they stop. The next start as oneself deletes the room.
- **The violet bar** stands at the top of every page of the test world, and no page uses that colour. Nothing of the test world shows before the bar is there. "Be the seller" and "Stop testing" work at once, also over a sheet and a large photo. What the test person has not sent yet goes out before that, for five seconds at most.
- **While testing nobody can change the sign-in of the admin:** the app refuses it by itself, and only renews it. "Your account" has "Stop testing" in place of the sign-out.
- **It ends by itself** when the app is opened more than 12 hours after testing began, when the second step is too old, when somebody is off the team, or when they have signed out. The dashboard then says "Testing has ended."
- **Real news that somebody taps opens as oneself.** The address in the message ends with `#own`, because Safari opens it by itself and our service worker never hears of it. While the app is open the phone makes no sound, so the bar says "You have real news."
- **Something that is not there says what it always says,** and below that "It may also be something real, outside the test world.", with a button that stops testing and opens it. "Share" says that the link only opens in testing mode.

**Known limits:**

- The test world has a catalog of its own, with only the examples and what testers type in. Paying, shipping, bids and stars are not in it, nor are reports to us.
- It is a little slower than the real app, because each request asks Supabase Auth once more, as those of the dashboard do. Price alerts and other jobs in the background can take half a minute longer.
- The website is always the real one, and so is its waitlist.
- When a page is opened for the first time, before the app is on the phone, a real public card can show for a moment.
- Whoever gets the phone of a tester in the hand taps "Stop testing" and is in the dashboard, as they are without testing.
- What a test person could not send within five seconds, such as a large photo on bad Wi-Fi, is lost when they stop.
- Its connections can bring a deploy to 56 of 60, so nobody tests during a deploy or on the day of a show.
- Real news that is tapped opens at once, and what the test person has typed is gone then.
- **Not tried:** a hosted Supabase project, and a tap on real news on an iPhone.
- API 1.15.0, which only grew. Migration 0022 adds the table `app.test_pairs`.

### D74. The new look: open, blue and not boxy (2026-12-30)

The founder: "The UI needs to be slick and open. I don't like the straight black, I think we should have some blue since that is the logo." They saw three directions and chose the calm one: "make it like A, make sure it is not boxy and still very modern." This is the first of four updates, for the whole app and the website. Pages for buyers and sellers with more data follow.

- **The page is white, and nothing on it has a frame.** No box around a list, a tile, a panel or a note. Room keeps two things apart. A text begins exactly below its heading. A hairline stands only between two rows of a list, never above the first, below the last, at a menu or up and down.
- **Blue is for what one can press, where one is, what is yours and the show that is on.** Text and prices are a very dark blue. Green is only for bids and what somebody gets, red only for a fall or a mistake. There is no black any more. Violet is only for the test world (D73).
- **Buttons are round.** The one thing to do is solid blue, every other one light blue without an outline, the least important only words. What has a ground can be pressed. A button that is off has none, only a thin line.
- **What is chosen is never told by colour alone.** It has a short round line, drawn as a border so that high contrast keeps it: below a word, above a tab of the phone, left of an entry in the menu of a computer.
- **The letters are Hanken Grotesk** (SIL Open Font License) in place of Inter. All of its digits are equally wide, so prices stand below each other. Large things are light (500), names and buttons 600, and nothing is heavier.
- A dark ground stays only where a picture is judged: the running camera and the picture editor. The sign with the QR code and whatever is printed stay dark on white, so that every phone and printer reads them.
- From 600 px on everything begins at the margin of the page, and a button is as wide as its words.
- The boxes of booths (D71) and the two large scan areas of 1.0.24 are gone, because "not boxy" is the newer word of the founder.
- The website has larger sizes of its own, at the top of `site.css`. Its pictures show the new app.
- The names of the colours and sizes are in `apps/web/src/look/tokens.css`, and a colour stands nowhere else.

### D75. The light of a photo: a warning before saving, brighter photos, and shadows (2026-12-30)

The founder: "warn me before saving when there's a shadow or the photo is too dark, make dark photos brighter, and lighten shadows where it works."

- **The app says it before a photo is saved**, next to the finished picture. "Take it again" is the main button then, "Use it anyway" the second one, and nobody is stopped. Only one thing is said at a time, and too dark comes first. The server says nothing about it, and the API is the same.
- **A slab that the phone is sure of still goes out by itself in good light.** With a shadow, a lightened shadow or too little light somebody sees it first. When a second look at the light does not answer, what was known before still counts.
- **Dark photos get up to 5.5 times the light**, as far as their grain allows. The lightest place says how dark it was. A little white print is enough on a card that is light otherwise, such as an old brown one. A nearly black card gets 2 times at most when only one coloured thing on it is light. In the dark no colour of a lamp is taken back.
- **A shadow is taken back only with a smooth map of the light**, never by the pixel, so scratches, creases and stains stay. It is found by its edge: each colour loses the same share all along it, and the edge goes on past the rim of the card. A warm and a cold lamp together are known, too.
- **When a trace could be seen, nothing is done and the warning comes:** a thin line, another colour on one side, a white that differs by more than 5% on the two sides, or a second edge that crosses only a corner.
- **The shadow is looked for once, on the whole photo.** The phone uses that answer for the sentence and for its small picture, so it shows what the server makes. A browser test compares the two.
- What the camera wrote into the file (exposure time, ISO, aperture) is not used. It could switch the warning off for a photo that is nearly black.

Numbers, on 660 photos of cards (real and drawn print) with shadows put on by our own code, and the same 660 without: 427 shadows were warned about, 13 lightened and 220 not seen. Of the 398 clear ones 25% got no warning (42% in the first version). Without a shadow 7 of 660 got a false warning, all on a full desk, and no picture was changed. The worst place of a lightened picture was 7.6 dE from the truth (34 before). Some limits were set with a part of these photos.

**Known limits:** Most shadows are only warned about. Both photos of the founder's Wiggins card get the warning, and their pictures stay as they were. A very faint trace can stay on a lightened picture. Shadows are only looked for on cards and slabs, not on boxes and "One more" photos. A black card without light print on a black ground is called too dark. When a photo is saved again as a JPEG, a shadow that is only just so can be judged differently. The first look and the picture take 65% more computing time on the phone (twice as much with a shadow), and the server 25 to 53% more. Nothing was tried on a real phone.

### D76. The servers for Home, Show mode and "What people want" (founder, 2026-12-30)

The founder wants a first page for buyers and a mode for the show (D55 and D71 change with the app). Asked whether we may show how many people want a card, from 10 on and never who: "yes you can, how eBay shows how many people are looking at an item, can do that as well." This update is the servers, the line on the page of a card and the words. The pages follow.

**What everybody can see now**

- **How many people want a card shows only in steps: 10+, 15+, 20+, 30+, 50+.** An exact number would show a single person who comes or goes, and at a booth that is the one who has just stood there. The list goes by the step too, or its order would say it.
- **Only what people add after the app has said so counts,** a card on the want list (`wanted.since`) and a heart (`watchers.since`). Both days are 2026-12-30, when version 1.0.33 said it: "Nobody sees who looks for a card. We only show how many, from 10 people on." on the want list, and "Everybody sees how many people watch a card, never who." in Watching. Before that they read "Nobody sees your list", and nowhere that hearts are counted. The count begins on the day after it, because somebody can have added a card an hour before the new words. When a day is empty again, the API says nothing from then on, also when the job does not run any more.
- **How many people watch an item shows from 3 on, exactly, and changes once a day,** at midnight in UTC, which is the evening in the United States. Whoever is one of them can take their own heart away and look again. With 2 they would know that the number is about one other person; with 3 there are still two.
- **An exact number shows a single person who comes or goes, and this one does too.** From 3 on everybody sees it, and a shop with two confirmed helpers of its own already with the first real person. It learns on which day, and not in which hour: counted at each full hour, it could put one more next to somebody who has just stood at the booth, and one less next to somebody it has just written to. We never say who, but a shop that had one visitor on a day can still guess. That is the price of "12 people are watching", which the founder wants as eBay has it.
- **One job counts both, and only the numbers that show are kept** (`people.count` at the full hour, tables `item_watchers` and `wanted_cards`). A small number is nowhere, not even with us. We chose a job and not the memory of the API, because two processes would give two answers, and a heart that is taken away leaves no trace from which the last count could be made again.
- **An item that becomes something else begins anew.** The rule is the one that ends its open offers: another card, another grade, another serial number or another slab, by the seller or by an admin, and not a corrected spelling. Its number goes at once, and the hearts from before do not count for it any more. Otherwise a seller could collect them with a card that everybody wants and then sell another one with them. People keep the item in their list, with what it was. Whoever taps the heart anew counts.
- **Who counts:** people with a confirmed email address and phone who are not locked out, and nobody of our team. For a want the people behind one shop are one person, and whoever works for a shop that sells the card does not count. For a heart the shop and its team do not count. Whoever has blocked the shop still does, or the number would tell the shop (D26).
- **"What people want" has a card once, in the grade that most of them look for,** and only while somebody can buy a copy of it now. Fewer than 5 such cards are no list. Wants for another player under the same number do not count, as in D33.
- **The change of the price in 30 days** stands only in this list: the middle of the newest sale of each seller against the 30 days before, with at least 5 sellers in both, never without a slab. D63 and D66 stay as they are for the chart. The number of sales shows from 10 on.

**What only the person sees**

- `follows.first_price_cents`: what an item cost when somebody tapped the heart, or its first price after "Coming soon" or "Ask me". It never changes. Old follows without news have it too, all others stay empty. When the item has become something else, the answer has none, so there is no "Up from" about a card that they never followed, and it does not stand first by its change. While it is not for sale the answer stays as it was, or it would tell that a private item has changed.
- `GET /me/waiting` is the first request of Home and the number in its menu: as a buyer and for the own collection. Of a shop it has only one number, so nobody forgets it. It is made of the code behind Deals, Messages, Sales and Shows, so it has no rule of its own about who sees what.
- `GET /shows/{id}/mine` is the walk through a show. `booth` on an offer says where the two meet, while it is open or on hold. When a seller is at two shows at the same time it is empty: only they know where the card is.

Migration 0023. API 1.16.0, which only grew.

**Known limits:** the list is up to an hour old, and the number of those who watch an item up to a day. Somebody with ten confirmed accounts can put a card on the list, and with nine they can learn that one more person looks for it, not who. What an exact number tells stands above. An item that became another card before migration 0023 still has the first price of the old one for whoever has followed it since then. Whoever follows an item that becomes another card still hears when that is cheaper than all they knew, as before.

### D77. Home for buyers (founder, 2026-12-30)

The founder: "There should also be a homepage for the buyer which should show like a dashboard of how many requests they have, the market on their favorite cards ... that is where deals could be displayed." The page `/home` is for buyers and for whoever only looks around; whoever has a shop sees another one there (D81). It changes D55 (menu) and D45 (Accept in a list).

- **It answers two questions in one look: what waits for me, and what has moved.** What runs out first stands large with its card, and the others are one line each, by their end. A message has no end and comes after what ends within a day. A phone shows 3 and a computer 5. The rest is one line that leads to Deals, and so are the own offers and what waits in a shop.
- **A yes is never one tap.** "Accept $80" opens a sheet that says how long the card is held and where one pays, with Counter and Decline far from the yes. When the offer changes meanwhile, nothing in the sheet can be pressed, and one line leads to what happened. What somebody has answered changes in the list at once, before the list is loaded again, so that nobody answers twice in a full hall. An offer online opens the sheet that says what is charged. "It is done" asks first too.
- **"Show the seller"** is what a buyer holds across the booth: whose it is, the card, the booth and the price, both large. A seller takes it for true, so the sheet knows how the hold is now: when it was let go, has run out or the card is sold, nothing of that stays, and the sheet says why. Without a connection the clock of the phone ends it, half a minute late, because clocks can be so far apart.
- **A favorite is one copy of one shop.** The large price and "Down from $275" are those of this copy, and "3 for sale from $42" are all copies in its grade. Cheaper is green, because it is good news here. Red stays for a mistake. What has moved most comes first. One card alone is large only while nothing waits: what is watched is never larger than what runs out.
- **A booth number belongs to the show where the phone is** (`pickShow()`). While somebody is at one show, a card at another is "Not here". When several are on and nobody has said at which one they are, each booth has the name of its show. A deal says where it is in any case, with the name of the show when it is another one.
- **A part without data is not there:** no zero and no dash. A gap has words ("Not here", "No bids yet") only in the table of a computer, beside cards that do have it.
- **"What people want" has steps ("Wanted by 20+") and never who.** Until there is such a list (D76) new cards stand in its place, those with a photo first, and we never say since when a card is there (D21). Both leave out what somebody watches already, and their own cards.
- **The page stays as it has begun while somebody is on it.** Whoever taps one heart after the other must not see another page come under the finger with the first one.
- **What one sees first is asked first:** `GET /me/waiting` and `GET /follows` (`sort=moved`, `market=true`). Then what people want, and only without that the new cards. The number in the menu is from the same answer. For a buyer the number at "Pending" on the page Deals is what stands there under "Your turn", so it and the messages add up to the one of Home. The page looks every ten seconds only while something runs at a booth.
- **One line for all that did not come,** with one button for all of it. The rest of the page stays. When one part has an answer again after the connection was gone, the page asks for the others too. An app that was opened without a connection asks again on every page as soon as the phone has one.
- While nobody can pay online there is no high bid and no word about it.
- The show stands at the foot of the menu of a computer, for buyers and strangers, and as the last line of Home on a phone: a dot while it is open, a ring until then. The words say the same, and change at the minute when the doors open or close. When several are on and nobody has said at which one they are, it says how many. A public page stays as the web server has drawn it, so there it comes with the next page: whoever opens a link from a chat causes no question more.
- Strangers have "Sign in" in words in place of the drawing of a person, on every page.
- **The app begins there** for whoever buys: from its icon, also from one that was put on the phone before there was a Home, and after a sign-in that is on the way to nothing else. In a browser an address stays what it says. Whoever sells never begins on this page: with a shop they have their own (D81), and without one they begin at Sell.

**What the API does not have, so the page asks once more for it:** an offer and a conversation have the name of a card only as one text, a conversation has no photo, and an offer does not say what was offered before. For a line that is in view the page takes the name from the favorites or asks for that listing, and keeps it for five minutes. Until then the text of the API stands there.

**Known limits:** the prices sold in 30 days are not in the row of a favorite: the API has that change only in the list of what people want. "What people want" has no page of its own, so "See all" opens the rest on Home, 24 at most. Photos stood on their light grey ground until D82.

### D78. One card for a seller (founder, 2026-12-30)

The founder wants all the data for a seller on the page of a card. So `/cards/{id}` and `/boxes/{id}` have a second face for whoever is on the side of a seller (D55). A buyer and a stranger see the page as before, and the web server draws that one for everybody. Nothing in the API changed.

- **"See the market" leads there** from an own card in the inventory, from the page of any card and from a slab that was looked up, each time in the grade of that copy. Only on the side of a seller: whoever buys has "Others like this one" at the end of the page, as before. A private card has no such link, because nobody shows it and there is no page about it yet.
- **The page is about one grade.** It begins with the own grade for which the best offer waits, then with another own one, then the one that sells most, and before payments the one with the most copies. An offer for another own grade stands in one line that leads there. The grades stand above with their lowest price. The address has the grade, as before.
- **One solid button, for what is worth most now:** an offer that waits, or else the best bid that one of the own cards can go to. An offer goes first when it is as much as the bid, because it ends. Without either it is the way to the booth, to the price or to a new card. One that is on hold says for whom and for how long. What the seller has asked a buyer for stands there too, with the time that is left.
- **What the page says about an own card does not get old while it is open.** A colleague can say yes to an offer or sell the card, and a hold ends. The page knows it after 30 seconds at the latest, and after 2 minutes when a card is sold for which nobody had made an offer. Every hold comes from an offer, so the offers decide whether a card is on hold, and when one is over the rest of the page is loaded again. The prices are those of the copies on the page, so no two numbers are from two moments, and the copies are loaded again when somebody comes back.
- **Every yes asks first,** and says what it does: accepting holds the card and ends the other offers, and selling to a bid takes the money at once. The question for a bid is the one of "Bids for my cards".
- **Before payments the page has no high bid, no last sale, no "Sell to" and no chart, and no word about them.** Then the own price and how many are for sale take their places among the large numbers, and beside "Buy from" stand the links to other sites and the numbers that the prices give. A part without data is not there.
- **"Buy from" has one row for each seller and price,** with the booth. A tap anywhere in the row writes to the seller. The own row is blue and changes the price in a sheet, so that nobody leaves the page that says what others ask. The sheet says when the new price would end an offer, also for a card of a second shop. The lowest price of the others is one that somebody can pay now: a card on hold does not count. While the own card is on hold, its row opens the offer. While people can pay online, the row of a card that is sent says "Buy" and opens the page of that copy, where the offer is made. It holds nothing (Q40).
- **"List yours" opens the page for a new card with this card and its grade.** What somebody has begun there before and not saved stays, unless they say otherwise.
- **"Wanted by"** comes from "What people want" (D76), the only place where the API has it. So it shows for the one grade that most people look for, only for the cards of that list, and to whoever has signed in, on both sides. A visitor gets the page that the web server draws, and that asks for nothing more. The change of the price in 30 days is the one of that list.
- **The highest and the lowest price stand in the chart.** The lowest one can lie below the line, when the same day has a higher one.
- **The name of another site is never the link** (`routes/market.ts`): it stands beside "Look up". Fanatics Collect takes no search in a link, so a tap copies the name of the card.
- What a seller asks the API for: the prices, all copies in one request for all grades, "What people want", and only with a card of their own the offers and bids for it. The offers are asked for again every 30 seconds while the page is open, because the bell does not count a second one for the same card. The own cards come from the inventory on the phone. A new phone does not have it yet, and then only the button waits for it.

**Known limits:** a bid does not say at which booth the bidder is, and "Buy from" has no stars, because the API gives neither. With several own copies the API is asked about the bids for one of them, the dearest that is sent. For the others the page goes by the rules of the API, which has the last word. Photos stood on their grey ground until D82.

### D79. The show for whoever walks through it (founder, 2026-12-30)

The founder: "the booths should actually be show mode where they can quickly access what they need to be on the show." `/shows` and `/shows/{id}` are that page now, and "Show" is its entry in the menu of buyers and strangers. The addresses are the same, so printed and shared links still open. It changes D55 (menu), D71 (the list of booths) and D45 (Accept in a list).

- **The list is a walk, and a stop is one booth with all its cards.** First where a clock runs for this person, the shortest one on top: the seller has asked for another price, or a card is on hold. Then by number. The next stop is large. So nobody is sent to booth 14 while a hold at booth 7 runs out, and nobody reads $85 while the seller asks $80. That is why the list waits for both answers (`/me/waiting` and `/shows/{id}/mine`). When only the offers do not come, the list stands there all the same and says that prices can be different.
- **The list looks again by itself:** every ten seconds while something runs at a booth, as Home does, and once a minute while the show is open. A card of the list that somebody else buys, or that costs more now, is no news, and nobody should cross a hall for it.
- **"Show the seller" is a proof only as long as the hold runs.** When the seller lets it go, sells the card or the time is over, the sheet says "The hold is over", and nothing of the name, the price and the booth stays on it. On Home too.
- **What one reads is above, and what one does stands at the thumb and stays there:** the field for the number of a booth, "Look up a slab" and "Scan a booth". On a phone its second buttons are darker than elsewhere (`--hall`), because a pale one has no shape in a bright hall. A computer has none of it: there the search above the page finds booths, shops and cards.
- **14 shows booth 14 at once,** with the own cards first and what the list says about them: the price for this person, the time that is left and the same button. What the booth has now counts more than the list, and what somebody else has on hold says so and comes last. An exact number goes before one that only contains it, two shops at one booth are both there, and 215 is "214-216". A number counts in the name of a shop only when no booth has it. All of that is known to the phone. Only the first cards of a booth are asked for, when nobody has typed for 0.3 seconds. Cards are looked for with the key Enter, in All cards with this show as the filter: there is only one page with filters.
- **"Seen" belongs to a booth** and sends it to the end. It comes back when a new clock begins there, and one that still runs stays in its line, or a wrong tap would hide it. **"Got it" never writes down a purchase** (D25). It asks whether they still watch the card or look for it, and stays only on this phone.
- **"Scan a booth" reads the sign with the QR code of D45.** It takes only the address of a shop on our own hosts, or on those of before, finds that shop among the booths of this show and opens its booth. It never opens, shows or sends what stands in another code. A shop that is not here is named, with the way to its page.
- **Before a show the page says when and where,** in how many days by the calendar of the show, who comes and what of the own list. "Remind me" is a file for the calendar, made on the phone. It rings a day before and two hours before the doors open, and of these only what is still to come, so that a reminder taken in the morning rings too. An iPhone downloads nothing for an app on its home screen, so there it is passed on.
- **Two shows at the same time:** the page asks once, and the phone keeps the answer as before. The other one is one tap away.
- **On a phone a dot at "Show" says on every page that one is on.** At night between two days it is a ring. With no show on there is nothing, from the minute on in which the last one ends: a mark that is always there says nothing. For buyers it comes with what waits for them. For a stranger the list of shows is asked once in five minutes, and not on a public page that the web server has drawn.
- **Whoever has no list yet reads how to begin one,** because the sign-in has promised them a list. Whoever has one, and nothing of it is here, reads that.
- **An offer that runs online is another price than that of the booth** (only while people can pay online). The booth keeps its price, and the line below it says "They ask $80 online" and leads to the offer.
- **What the old page had stays:** the heart for the show, all of its cards ("See all cards"), its days, its place and its own page ("When and where"), and the other shows.
- The web server draws the same page for a stranger, with the dock, and never says who sells (D48). What somebody types there before the app is there goes on in the app.

**What the API does not have:** an offer has no price of its card for a buyer and its name only as one text. For an offer on a card that is on neither list the page asks for that listing once and keeps it for five minutes. `/me/waiting` has only five own offers. With more the page asks for all of them.

**Known limits:** without a connection an open page goes on (the list, "Seen", finding a booth), but it does not open anew: that is the next update. The codes of slabs lead to "Look up a slab" as it was. A hold whose seller is at two shows now is only on Home, because only they know where the card is. Nothing was tried on a real phone, with real keys over the page, or in a hall.

### D80. A lively test world (founder, 2026-12-30)

The founder tries every new page in Testing mode (D73). With one shop and one copy of each card, the page of a card for a seller, Home and Show mode were empty there. They should show what they show on a good day, without any work before.

- **Five neighbors stand at the show that is always on,** in the booths 7, 14, 22, 31 and 38, with 26 cards and boxes: those of the example shop in the same grade at other prices, some in other grades, and two that it does not have. Twenty people without a last name look for cards. All of them are made up and belong to the whole team. Nobody can be one of them, because the door lets an admin in only as one of their own two.
- **A test buyer finds** five hearts (one card got cheaper and one dearer since), three cards on the want list that somebody there has, a counteroffer, an own offer that waits, a card on hold and an unread message. **A test seller finds** two offers, an unread question and others with the same cards.
- **It is made by the functions that a real request goes through,** so an offer, a hold, a price and a heart have the same rules, history and news. Only what is not from a request is written directly: the photos, which are finished files, and the yes of the show to a booth, which nobody runs. For the change of a price a neighbor has the price of before for the moment in which the buyer taps the heart, in one transaction. So nobody else sees it, and a colleague who begins later gets a true change too.
- **Offers and holds end after half an hour, and new ones come when none waits any more,** each time for the cards whose turn is longest ago. That happens with each start from the dashboard. The bar ("Be the seller") does not ask the real world, so the door looks as soon as the other one of the two asks for something. For whoever stays the same person it looks again with the next page after two minutes.
- **Everything else comes once.** What a tester has changed, sold, answered or taken away stays so, and what the buyer looks for already keeps its price. A heart and a want leave no trace when they go, so the history of the test world has a line for each of the two lists. No migration, and nothing in the API changed.
- **Whoever starts waits half a second at most,** and not at all while a colleague gets theirs. The rest comes after the answer, one step after the other. The neighbors come one by one, each with a booth and all photos before anybody sees its cards. Each step looks what is missing under a lock, so it does not matter where the server stops, and two starts at the same moment make nothing twice. A step that fails is reported, and the next start tries it again. A world from before gets all of it with its next start.
- **"Wanted by" and "people are watching" come only from the job** `people.count`, with as many people as the steps of D76 need. Nothing counts that was there on the day of `wanted.since`, so the crowd comes with the first start after it, and anew when that day changes. The filler and the job ask the same `isCountedSince()`. What people want then shows within a minute. How many watch a card shows after the next midnight in UTC, as in the real app.

Numbers on one busy machine, with a stand-in for the photos (the middle of 7 or 9 starts, before and after this update):

| Start | Before | After, until the answer | After, until all is there |
| --- | --- | --- | --- |
| The first one in an empty test world | 295 ms, 408 questions to the database | 844 ms | 1,515 ms, 2,134 questions |
| Again, and nothing is missing | 17 ms, 11 questions | 35 ms, 29 questions | the same |
| Again, after the offers have ended | 13 ms, 11 questions | 170 ms, 235 questions | the same |

On a hosted project each question and each of the 46 uploads for the neighbors takes longer. The half second is the limit there too, and the rest takes some seconds the first time. With 3 ms more for each question and 120 ms for each upload (a guess) the answer came after 3 seconds, the offers of the buyer were there after 7 and everything after 9.

**Known limits:** nobody answers for a neighbor or for the crowd, so an offer to them waits until it ends. A card can be on hold for one person only, and six are there for that, so a seventh tester in the same half hour finds none. The photo of a slab shows its grade, so three slabs in another grade have no photo. "Wanted by" stands only on the pages of baseball cards, because the page of a card asks for the list of its sport, and there are five wanted cards of one sport only. Whoever has blocked a neighbor gets no offers from them.

### D81. Home for sellers (founder, 2026-12-30)

The founder wants "seller portal data" where a seller begins, with the status always in view. So `/home` has a second face for whoever is on the side of a seller and has a shop. Buyers and strangers keep theirs (D77), and a seller without a shop is still led to Sell. It changes D55 (menu and start) and D77.

- **What comes first:** the booth and the show, the money of today, and the offers that this shop can answer, the one that ends first at the top. Three are in view, the rest is behind "See all". Then what people want, and the last 7 days. A part without data is not there. With nothing to answer the own cards take the place of the offers, and with fewer than 5 of them the page says how more come in. On a low phone, as high as the page of a browser, there is less room between the parts, so that the first offer can be accepted without scrolling.
- **A card on hold is not to be had, and the page says so.** One card alone says for whom it is, for how much and how long, and leads to the offer. Beside others it has "On hold" in the place of its price. The offers decide which one it is (D78), because the copy on the phone can be ten minutes old.
- **One solid button: "Sold at booth".** On a phone it stays above the bar at the bottom, with "Add a card" beside it, which leads to Sell. A shop without any card has "Add a card" as the solid one. It reads "Add your first card" only when it has never sold one: after the last sale the money stays on top, and below it stands "All sold". A sale begins with the card here, so a sheet finds it first: the slab in front of the camera, or a search in the own cards. Both work without a connection, and without a camera the search is back by itself. Then comes the sheet of the inventory, with its question (D45).
- **Accept and Counter open the sheets of Home and of the market page,** so a yes is never one tap, and Decline asks first. What is answered goes from the list at once, and an offer that has ended meanwhile cannot be answered in an open sheet.
- **The money is what buyers were charged,** at the booth and online, without sales that were given back: the same sales as on the page Money (`REPORTED_STATES`). `GET /seller/sold-lately` gives count and sum for each of the last 7 days, on the clock of the phone, whose time zone is checked. A day has 23 or 25 hours when the clocks change. Everybody in the team may see it, as they see each sale. Only the owner has "Show profit", after a tap, because the phone is often turned to a buyer. The tap uses the page Money's own route, with its rules about plans. So the button is there only for a plan with that report. While people can pay online, owners in the free plan have it too, because it leads to the plans.
- **The profit always belongs to the money beside it.** A colleague can sell while it is open. Then it is asked for again, and until both know the same sales it says "One moment."
- **A sale without a connection is in no sum.** One line says how many are still only on this phone.
- **"You have what people want"** has cards from "What people want" (D76) that this shop has in that grade, with the step ("Wanted by 20+") and never who. The list is asked for each sport, for the three that the shop sells most. The action goes by the rule of the page of a card (D78), but a bid counts only for the cards that it can go to.
- The page looks at the offers every 30 seconds and at the money every minute. It is a file of its own, so a buyer does not load it, and the first page did not grow.

API 1.17.0, which only grew. No migration: the sum uses the index of `sales` by seller and time. In a table with 110,000 sales a shop with 10,000 of them in 208 days took 0.3 ms in the database and 5 ms for the whole request. With all 10,000 in one week it took 7 ms and 8 ms.

**Known limits:** a sale by a colleague shows after a minute at the latest. The cards are the copy on the phone, which can be up to ten minutes old. A shop with cards of more than three sports has no wanted cards of the others.

### D82. Cards without their grey ground (founder, 2026-12-30)

The founder: "make it like A make sure it is not boxy and still very modern." In drawing A the cards stand by themselves on the white page. In the app each photo was a light grey box with the card in it. This is the last part of the new look (D74), and it changes how a card is shown on every page.

- **The picture stays as it is, and the API says where the card is in it.** The stage is the same for all pictures and the card lies in its middle, so the code that makes a picture knows the place to the pixel. It writes it into `checks` of the photo (`Cut` in `packages/domain`): a slab or a card, the place in shares of the picture, the form, and the radius of the corners. A page shows only that part. Nothing on the card is changed, and nothing is drawn. No migration: `checks` is JSON.
- **Every answer with a photo has it** (`cut`, and `photoCut` beside a `photo` that is only a link). It is null for a whole photo and for one of which nobody is sure. Then the photo shows as it is, with small corners and no shadow. An answer that a phone has kept from before has no such field and is treated the same. It says nothing that a stranger does not see on the picture anyway.
- **Pictures from before** are looked at once by a job (`photos.cut`, every 5 minutes until all are done). The size of a slab is always the same, and that of a card follows from its corners, with the sizes of before D56 or those of now. The job then looks at the picture itself: around the card there has to be only the ground with its shadow, on all four sides, or the answer is null. It works on one picture at a time, can stop anywhere and run twice, and reads the table in pages of 500 rows: 0.7 seconds for a picture, and 1.7 for 200,000 rows that need nothing. One that fails twice is left for the next start of the worker, so that the others do not wait for it. When only the process has ended, as on a machine that is short of memory right after an update, nothing is written down and the picture gets another try.
- **The small picture has 600 pixels in place of 360, with the same bytes.** A list shows only the card on it, so 360 were too few. At a lower quality (36 in place of 80) more pixels look better: the likeness to the large picture (SSIM) is 0.92 in place of 0.86 at the size of a computer and 0.96 in place of 0.92 on a phone. 23 real pictures take 23.7 kB on average, and 23.9 before. One that is too grainy for that gets the size of before. `SLAB_CAPTURE.md` asked for 360 at 80. The job makes the small ones of before again under the same name.
- **One part shows a card everywhere** (`parts/Picture.tsx`, and `public/Still.tsx` for the pages of the web server). A card without a case is 80% as wide as a slab, one on its side as wide as a slab, and all cards of a row stand on one line, as do the prices below. A card without a photo has its number there, large and light. The form is known before the file is there, so nothing moves. On a computer four cards stand beside each other, as in the drawing, and none is wider than 249 pixels, half of what the small picture has for it.
- **The large look shows all of the file,** because whoever judges a card wants to see its edges on the ground of the stage. The page has the colour of that ground then, so nobody sees a box. The ground of before D56 was a little darker at its edges, so the outermost 4% of the file fade into the page. No card is so far out. The finished picture before saving, the editor for the corners and the second photo are as before.
- The corners of a card without a case are as sharp as on the picture. The drawing makes them round by 2.4% of its width. That would cut off 0.6 mm at each corner of a sharp card, and a buyer looks there first.
- The web server may not give an element a style of its own (`policy.ts`), so its pages have one `<style>` with the number of the page for the places of all their cards.
- **The pictures of the test world** (D73, D80) are finished pictures of our own stage now, made by the same code from the slabs and cards that the website shows, without a certificate number. A world from before gets them with the next start.
- API 1.18.0, which only grew. One new queue.

Numbers, on 39 pictures (6 slabs, one slab on its side, which the app takes for a card, and 32 cards: 12 real prints, both sides of the founder's card at its edge and at its toploader, and drawn ones with white, black, grey and silver borders, in sleeves and toploaders, narrow, wide and with round corners), each on the stage of now and of before D56:

| | New pictures | Pictures from before, by the job |
| --- | --- | --- |
| The place is found | always, the code knows it | 78 of 78 |
| Of the card nobody sees | 0 pixels of 1,196 | 0 pixels |
| Ground that is left at a side | 0 pixels | 0 pixels |
| Radius of a corner | exact | 1 to 2 pixels sharper than it is on a slab, exact on a card: 0.8 pixels of ground at most |
| Another size than the right one is taken | never | never, also 4 pixels beside it on each side |

"0 pixels" counts whole pixels of the large picture. On a screen the outermost one can be half card and half page. There a light line of the ground could stay between a dark card and its shadow, on phones with an uneven number of pixels for each point. So the picture stands 0.3% taller than its place in a list, and 0.15% where a card stands alone: that much of its foot, 0.3 and 0.13 mm of a card, shows only in the large look.

**Known limits:** the outermost 0.2 mm of a card were cut off before too (D56), and the outermost 0.14 mm of a slab. A picture that was made with less than the full shadow, which only the API can ask for, is not recognised by the job. Until the job has been there, pictures from before show with their ground. A white border on the white page has only its narrow shadow as an edge.

### D83. Two names for a sealed box, and a steady Home (2027-01-01)

- **A box has two names, as a card has since D45.** `describeBox()` is for a comparison and stays as it is stored: 2024 Topps Chrome (hobby_box). `nameBox()` is for whoever reads it: 2024 Topps Chrome Hobby box. Offers, deals, bids, follows and messages have the second one. Many people type the brand or the kind into the name too ("Topps Chrome Hobby"), and then it is not said twice. Whoever has to see what differs, as in the report of an import, reads every word that was typed: `spellBox()`, 2024 Topps Chrome Hobby (Hobby box). What was stored before keeps its text. On the live site there was no such row.
- **What waits on Home keeps its height while details come.** The name of the card in parts and what somebody had offered before come a moment later, and each moved "Accept" by a line, so whoever tapped just then met the button and not the line. Accept asks first, so nothing was lost. The place for both is there from the beginning. A name that really takes two lines still moves it.

### D84. What a last look at the cards without their ground has found (2027-01-01)

Two fresh reviewers read the code of D82 and D83, and a third looked at every page with a card on a phone and on a computer. A fourth tried to refute each point. What was left is corrected, each with a test:

- "Sold at booth" on Home did not pass on where the card is on its picture, so its list still had the grey ground. Two pictures of the app on the website and the drawn box of the test world had it too.
- The cards of a booth in Show mode stand on one line, as everywhere else.
- **The large number in place of a photo is read aloud unless the words beside it say it** (`isNumberSaid`). On Home and in Show mode only the player stands there, so nobody could tell two cards of one player apart by ear. "Buy from" shows the number of the card, and not one from the name of the shop ("#1 Sports Cards").
- A name that we could not load stays while the app asks again.
- **A restore takes the newest small picture.** `photos.cut` makes a small picture again under the same name, so the one from before is in "deleted" of the backup. The restore copied that one last. Now "deleted" only fills what is missing, its last day first.
