# What only the founder can do

As of 2026-12-29, for M0 to M9. The builder keeps this list up to date. The numbers Q1 to Q116 lead to the full question in [DECISIONS.md](DECISIONS.md).

## 1. To do

| When | What | From | Costs |
| --- | --- | --- | --- |
| Soon, answers take time | [ ] Write to collectors-apis@collectors.com: may we look up PSA and SGC certificates, store the results and show them to buyers, and at what price? (Q3) | M2 | Unknown |
| Soon | [ ] Find a source for the card checklists that we have the right to use (Q6). Without one the catalog only has what sellers type in | M2 | Unknown |
| Soon | [ ] Take about 50 photos of real slabs for each grader, with a phone and in normal light. The cutting out of slabs has only been tried on drawn ones (Q25) | M2 | Nothing |
| Soon | [ ] Find a lawyer and a tax adviser: sales tax, who carries which loss, terms with sellers, what people agree to when they sign up, how long data is kept (Q12, Q45, Q53, Q54, Q55, Q94) | M4, M5, M8, M9 | Yes |
| Before a pilot | [ ] Choose the address (domain) of the app. Best before the first QR code for a booth is printed: printed codes keep their address. A later move works, as long as the old address stays switched on (Q90) | M8 | A little each year |
| Before a pilot | [ ] Set up an email address for people who need help, and say who reads it each day. The app shows it, and cannot run without it (Q91) | M8 | Little or nothing |
| Before a pilot | [ ] Take an iPhone, an Android phone and a second person, and go through [part 4 of the list](SIGN_OFF.md#4-try-it-with-two-phones-before-the-first-show). So far only a computer has used the app (Q93). Above all: does news reach a phone in a pocket? It is built and free, but an offer at the booth ends after 30 minutes (Q41, Q92). The scanner too was only tried with drawn slabs, so bring twenty real ones. **The biggest risk for the pilot** | M4, M8 | About four hours |
| Before a pilot | [ ] A Supabase project for the test version is there since 2026-12-28 (database, sign-in, photos). For real people choose its plan (Q74), and a service for the codes by text message and email (Q76). Without the one for email nobody can sign in, because there are no passwords | M1, M7, M8 | $25 a month for Pro, which is recommended, and each text message |
| Before a pilot | [ ] Make two projects at Sentry, the service where error reports arrive: one for the server and one for the app. Without the second one nobody learns that a page is broken on some phones (Q100) | M0, M8 | Free at first |
| Before a pilot | [ ] The server runs on Render (your decision of 2026-12-28), with Supabase for the database, the sign-in and the photos. A test version runs there since 2026-12-29 ([RENDER.md](RENDER.md)). For the pilot choose plans that never sleep: three programs run all the time (Q16) | M7 | Yes |
| Before a pilot | [ ] Choose a place for the backups, and two people who have their password (Q75) | M7 | A few dollars a month |
| Before a pilot | [ ] Say who is called when the site is down at a show (Q78) | M7 | |
| Before a pilot | [ ] The [list for M7](SIGN_OFF.md) is signed (2026-12-28). Left are the blanks in part 2, such as where the backups are and who has their password, and part 3 with a real server | M7 | |
| Before a pilot | [ ] Find a show and a few sellers who try it, and ask them about bundles and trades (Q46) | M4 | |
| After the start, every 3 months | [ ] Somebody tries whether a backup can be brought back: [Restore drill](RUNBOOK.md#restore-drill). It holds the data of real people, so it is deleted the same day | M7 | A second Supabase project for a day |
| After the start, once a month and before a large show | [ ] Look at the size of the database: [the RUNBOOK](RUNBOOK.md#the-database-is-full) says where | M7 | |
| Before the website goes online | [ ] Look whether the name Dealt Cards is free, as a name of a company and as a domain. Budget and launch date (Q15) | M9 | A little |
| Before the website goes online | [ ] Give [LAW.md](LAW.md) to the lawyer, with the blanks filled in: name and address of the company, host, mail service, text messages, backups. It says what the software keeps about people and which rules it has. Ask for two texts: the terms, and what we do with data. When they are there, [this page](../apps/web/legal/README.md) says how to put them in on GitHub. You need no programmer for that (Q94, Q111) | M9 | Yes |
| Before the website goes online | [ ] Ask the lawyer about the waitlist: may it start before there is a privacy notice (Q109)? | M9 | Yes |
| Before the website goes online | [x] Say whose the cards and the photos in our pictures are. You confirmed on 2026-12-29: all six cards are yours, and all six photos too (Q113). So this one is done | M9 | Nothing |
| Before the website goes online | [ ] Ask the lawyer about the pictures. The six cards and the photos of them are yours. What is printed on them belongs to others: the photos and drawings, the names and faces of Mickey Mantle, Bryce Young, LeBron James, James Harden, Rui Hachimura, Kobe Bryant and Michael Jordan, the signatures of the last two (Kobe Bryant has died, and Mickey Mantle too), the logos of their teams and leagues, Topps, Donruss, Upper Deck and the PSA label. Two pictures of the app also write Topps, Donruss and PSA next to a price. May we use all this to advertise (Q113)? If the answer is no, the pictures from before can come back: "Another picture" in the [RUNBOOK](RUNBOOK.md#the-website) | M9 | Yes |
| Before the website goes online | [ ] Read the five pages (home, for sellers, for buyers, pricing, waitlist) and say what is wrong. Then open home, the waitlist, a show, a card and `/terms` on an iPhone and on an Android phone, join the waitlist with your own email, download the list as an admin and take yourself off, send the link of a card in a chat and look at its picture, and go from the installed app to the website and back | M9 | Nothing |
| Before the website goes online | [ ] Look up whether the two names that we made up for our pictures belong to somebody: Second Row Cards and Lakeport Card Show (Q114) | M9 | Nothing |
| Before the website goes online | [ ] Every admin sees the email and phone number of everybody, and can download the whole waitlist. Decide who is one, and with which service you write to these people on the day of the opening (Q110) | M9 | Little or nothing |
| When you are ready for payments | [ ] Set up Stripe for tests. The account exists since 2026-12-26. Steps 2 to 5 in the [RUNBOOK](RUNBOOK.md#set-it-up-once) are left, above all Connect, which pays the sellers. Then say so, and a secure form for the test key opens. Never paste a key into a chat. Until then nobody has tried to buy something in the app with the real Stripe | M5, M8 | Nothing |
| When you are ready for payments | [ ] Answer the five questions in part 2 | M5 | Nothing |
| Before real money | [ ] Confirm the fees with Stripe (Q9), and allow real payments in writing. Until then the app refuses a live key | M5 | |
| Whenever you like | [ ] On GitHub, Settings, Security: switch on "Private vulnerability reporting". `SECURITY.md` promises people who report a hole an answer within 3 days and a plan within 14. Say so if that is too short | M7 | Nothing |
| Whenever you like | [ ] Decide whether the repository stays public. Everyone can read the PRD in it, with your name, and this list | All | |
| Whenever you like | [ ] Read and merge the pull requests, from 1 upwards. Nothing is merged without you | All | |

## 2. To answer before M5 is merged

The PRD does not allow these five steps, and a payment needs them. They are built as in the middle column.

| # | Question | Built as |
| --- | --- | --- |
| Q48 | A card is paid online but never sent. Does the buyer get all the money back? | Yes, and the card goes back to the seller |
| Q47 | A seller sells a card at the booth that somebody has just paid online. Who gets it? | The person at the booth. The online buyer gets everything back |
| Q49 | The money goes back to the buyer after the sale is over: a bank takes it, or you refund it by hand at Stripe. May a finished sale still become "refunded"? | Yes, but only in these two cases. The app then takes the share of the seller back |
| Q50 | A payment fails. May the buyer try again? | Yes, for 24 hours |
| Q51 | May a buyer report that a parcel never came? | Yes, from day 7 |

## 3. Decisions about money, before real payments

| # | Question | Built as |
| --- | --- | --- |
| Q52 | A paid sale is cancelled. Stripe keeps its fee, $145.30 on a $5,000 card. Who pays it? | We do, without a limit |
| Q53 | A buyer gets their money back from the bank after the seller was paid. Who carries the loss? | The seller for 30 days, then we |
| Q9 | Stripe also charges us about $2 a month for each active seller, and 0.25% + 25¢ for each payout. A $10 sale by a free seller loses money. Is that all right, or is there a minimum price? | Fees as in the PRD |
| Q10 | Do the 4% also count for shipping? Without a limit someone can ask $1 for a card and $99 for shipping | No, only for the card |
| Q11 | From what price does a parcel need a signature? | Never |
| Q8 | The times: 24 hours to fix a payment, 5 days to send, 14 days until a parcel counts as delivered, 3 days to answer a dispute, 7 days to send a card back | These |
| Q54 | Who pays the postage when a card goes back? Does a fake go back to the seller? | The buyer. The seller or an admin decides |
| Q56 | Are sellers paid each day or each week? | Each week |
| Q57 | You give back a part by hand, for example $20 for a soft corner. What does the seller get? | Not paid yet: nothing, until a person pays them by hand or gives back the rest. Paid already: they keep it all, and we lose the part |
| Q58 | The $30 plan promises a "booth page" and the $100 plan an "export". Everyone has a booth page, and there is no export. Build it, or change the plans? | As it is |
| Q103 | Your $30 plan has bulk scan and comps, and today everybody has them for free. Do free sellers lose them when the plans start, or does the list change? | Nobody loses anything. The website shows your list as planned prices |
| Q19 | A seller goes back to a plan without staff logins. Do the staff lose access? | No, but nobody new can join |
| Q55 | How long do we keep addresses, tracking numbers and photos of disputes? | For ever, but hidden |

## 4. Built with a careful default

Only say something when you want it to be different.

| # | Question | Built as |
| --- | --- | --- |
| **M2** | **Catalog and inventory** | |
| Q4 | May sellers on the free plan tease items? | Yes |
| Q23 | What is "bulk scan" of the $30 plan? | Everyone can scan without limit |
| Q5 | Do teasers and "next show" items count towards the 50? | Yes |
| Q17 | Do staff see cost and profit? | No, only the owner |
| Q20 | Do 12 of the same box count as 12 items? | Yes |
| Q21 | What happens to a slab that its grader has withdrawn? | The seller sees a flag |
| Q22 | Does a slab have a second grade, for the autograph? | No |
| Q24 | Are photos compared to find copied ones? | No, only certificate numbers |
| Q26 | The photo shows another certificate number than the item. May it be published? | Yes, and the seller sees a flag |
| **M3** | **Search and shows** | |
| Q27 | Who may create a show and assign booths? | Admins create shows. Sellers add themselves, "not confirmed" until the show does it |
| Q28 | Are booth numbers public before the show? | Yes |
| Q29 | Can an item for the next show also be sold online? | No |
| Q30 | What does "Recommended" put first? | The best match, then what can be bought now, then the newest |
| Q31 | Which cards are "Rookies"? | All that the maker marks, also parallels |
| Q32 | Do cards that were signed later count as autographs? | No |
| Q33 | Do cards have a team, so that "yankees judge" finds something? | No. Recommended soon after the pilot |
| Q34 | What do buyers read about the checks of a seller? | Only whether an item ships |
| **M4** | **Offers and sales** | |
| Q7 | A held card is sold to somebody else at the booth. Does it count against the seller? | No |
| Q36 | Can buyers make offers before a show and pick the card up there? | No, only write messages |
| Q37 | Can a buyer offer more than the price? | No |
| Q38 | Can people make offers for teasers? | No |
| Q39 | Which plan has the profit reports? | Profit and loss from $30, by show from $100 |
| Q40 | Is there a button "Buy now"? | No. An offer at the full price does the same |
| Q42 | A buyer never comes. Do the other offers come back? | No |
| Q43 | Is there a third role, Manager? | No, only owner and staff |
| Q44 | May people send phone numbers and links in messages? | Yes. Think about it again before real payments, because a sale outside the app has no fee |
| Q59 | Do people see how fast a seller answers and who did not come (TRUST-5)? | Not built, only ratings |
| **M6** | **Bids, prices and alerts** | |
| Q60 | May the public list of bids be up to an hour old, and is it all right that one person has either named or anonymous bids? | Yes to both. Otherwise people who watch the page can find out who bids anonymously |
| Q61 | When does a seller learn who an anonymous bidder is? | When they accept. After two accepted bids in 30 days that they did not go through with, they cannot accept more. It does not count when the payment failed, or for the first five a month who pay at the booth |
| Q62 | How much can someone promise with open bids? What happens to those who do not pay? | 25 bids and $10,000 in all. After two unpaid purchases no new bids for up to 30 days. They have 24 hours to fix a payment, unless the seller ends the sale before that. They learn of it in the app, and on phones that get news |
| Q63 | The seller always pays the shipping on a bid. Is that all right? | Yes. Offers can say something else |
| Q64 | Can people bid on cards without a slab, or on "PSA 9 or better"? | No, only one exact grade, or a sealed box |
| Q65 | Can a dealer bid on a card that they sell themselves? | No |
| Q66 | Do buyers show in the feed of sales by name? | No, unless they want it |
| Q69 | Can an admin stop a paid sale when the card looks fake? | No, but the seller is not paid before an admin decides. Later than 48 hours after the delivery the seller is paid, and only a refund at Stripe helps |
| Q13 | Who sees the prices of past sales? | Everyone |
| Q70 | What are the "advanced alerts" and "market trends" of the $100 plan? | Not built. Alerts are free for everyone. Do not advertise either |
| Q71 | News in the app is deleted after 90 days. **Please confirm this one**, because it deletes data | Yes. Offers, sales and messages stay. We also forget then which cards someone was told of, once these are not for sale any more |
| Q72 | Do followers of a show hear when its hours or its hall change? | No, only of a new day and when it is cancelled |
| Q73 | Do want lists and price alerts work for sealed boxes? | No, only for cards |
| **M7** | **Running it for real** | |
| Q77 | May the sign-in check that a person is asking and not a program? Otherwise one person can use up the emails and text messages of an hour, and nobody else can sign in | No. The app is ready for it. **Recommended before the first show**. It needs one more account, at Cloudflare, free at first |
| Q79 | How many people come to the first show, and how many shows are on a weekend in the first year? | 300 visitors with 40 sellers, and 20 shows with 6,000 visitors |
| Q80 | Which plan do sellers have while nobody can buy one? | Free, with 50 cards. You or another admin give the $30 plan to those who need more |
| Q81 | How much may be lost in a crash, and how long do we keep backups? | Up to a day, and up to an hour on show days. Kept for 30 days |
| Q82 | Are the limits right, above all 20 new conversations an hour and 60 a day? | These, all in one file |
| Q83 | Is a phone number alone enough to sign in? | Yes |
| Q84 | How often do admins type their code? | Every 12 hours |
| Q76 | How many codes may go out in an hour, and how long does one by text message work? | 1,000 emails and 300 text messages. 5 minutes, because in a hall a message can take long |
| Q85 | Which words may nobody have in their name? | admin, moderator, official, staff, support, verified, Stripe, PayPal and similar ones. This also refuses somebody whose last name is Staff |
| Q86 | When payments come, are the items from before sold online too? | No, only when the seller switches shipping on |
| Q87 | May the app run on a host that cannot lock the photo process in? | Yes, with a warning |
| **M8** | **The app** | |
| Q89 | Do people sign in without a password? | Yes. They type a code from an email or a text message. There is nothing to forget, but the message has to reach them in the hall |
| Q90 | Is one address enough, or does our server need one of its own? | One, if Render can send a part of it to the server. Two also work, and are slower |
| Q91 | Where do people write to for help? | To the address that you choose, see part 1. The app sends them there when they need more than 50 cards, have a new email address, or want to delete their account |
| Q92 | Is news on the phone enough, or do text messages come on top? They cost money | News only. On an iPhone it needs the app on the home screen. When the phone of a seller stays silent, the app says so during the show |
| Q93 | Who tries the app with real phones and real slabs? | Nobody yet, see part 1 |
| Q94 | What do people agree to when they sign up? | Only that they are 18 or older. As soon as there are terms, the app shows a second box that asks for a yes, and keeps which text it was and when |
| Q95 | Somebody signs out while sales or new cards wait on their phone, because there was no reception. What happens to them? | They stay there, after a question, and are sent when the same person signs in on that phone again |
| Q96 | May the phone of the owner remember what each card has cost? | Yes, but never in a list, so that a buyer does not see it. It goes with the sign-out, except for new cards that are not sent yet (Q95) |
| Q97 | How does each slab get the name of its card? The scan only gives its number | The seller types it, or brings a spreadsheet. 100 slabs take about an hour, as long as we have no list of cards (Q6) and no grader (Q3) |
| Q98 | Does a sale need a second tap, and does only the seller see a new card at first? | Yes to both. A sale cannot be taken back |
| Q99 | How long do people stay signed in? | Until they sign out. Whoever has lost a phone can sign out everywhere at once |
| Q100 | Does the app report its errors to a place of its own? | Yes, see part 1. It never sends a name, an address or what somebody has typed |
| Q101 | Can somebody leave a team by themselves? | No, only the owner can take them out |
| **M9** | **The website** | |
| Q104 | When may Google and others find us? | Not yet. One setting switches it on, best after the address is final |
| Q105 | May people find in Google at which booth a seller stands? | No. The names of sellers only show in the app |
| Q106 | Should a link that somebody sends show the price in the chat? | No, only the card. The price can change |
| Q107 | May the home page show cards of sellers whom nobody has checked? | Yes, those at a confirmed booth first, and you can take a card down |
| Q110 | How long do emails stay on the waitlist? | A year, then they go by themselves |
| Q112 | Somebody blocks a seller. Do they still see that seller's cards in the search? | Yes, as today |
| Q115 | May companies that train AI read the public pages? | As every other robot |
| Q116 | May people make an offer for a card that somebody only shows in their collection? | Yes, as you said on 2026-12-29 (D57). The owner has 2 days to answer. After a yes the card is held for 7 days, and the two arrange the payment and the handover themselves: we take no money and no fee. Offers are on for everybody who shows a collection, also for those who showed it before, until they switch them off. In a shop the team answers them too. Say when one of these should be different |

## 5. Before launch, from M6 and M7

| # | Question |
| --- | --- |
| Q14 | Someone has to read the terms of eBay and Fanatics Collect: may we link to their pages of past sales? Until then we only link, and show nothing from there. The links can be switched off with one setting |
| Q67 | The terms for sellers have to say that the price of each online sale is public |
| Q68 | Ask the lawyer about the INFORM Consumers Act: must we collect and show more about sellers with many sales? |
| Q18 | Admins need a second factor to sign in, and there have to be two admins, because nobody decides about their own case. Please look in the dashboard of Supabase whether the second factor is free in your plan: nobody has confirmed it |
| Q88 | Ask the lawyer how people can delete their account, and what we have to keep. The app tells them to write to your address for help. There are no steps for it yet |
| Q108 | Does sales tax come on top of $30 and $100 a month? The website will have to say it |
