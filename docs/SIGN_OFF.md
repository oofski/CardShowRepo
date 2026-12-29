# Sign-off for M7

**Signed off by the founder on 2026-12-28,** as a whole: "can you also mark M7 as done I am good on it". So M7 is passed.

The points below are not ticked one by one, because the founder has not named them one by one. **What is still left before the first show:** the blanks in part 2, such as the place of the backups and who has the password, and parts 3 and 4, which need a real server. A version for trying things out runs at Render since 2026-12-29. The server for the pilot is still to come.

## 1. Look at it (about 20 minutes)

Every change goes through a row of checks. Open [the checks of the pull request for M7](https://github.com/oofski/CardShowRepo/pull/8/checks). A green tick means that all of it worked, and one mistake makes it red.

| | Point | Where you see it |
| --- | --- | --- |
| [ ] | No known hole in the packages we use | The check **packages** |
| [ ] | No password or key in the code, not even in old versions | The check **secrets** |
| [ ] | Nobody can see or change what belongs to someone else | The check **checks**. It tries every address of the API as 21 kinds of people |
| [ ] | Nobody can flood us | **checks**. One person sends 100 requests at a time and another writes to everybody. Both are stopped. For everybody else each sale works at the first try, and a search at the latest when the app has asked again: when very many people read at the same moment it hears "in a moment" |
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
  - Everyone can see which booth has which cards at what price.
  - One attacker in a hall can stop searches for people there who are not signed in. For those who are signed in they go on.
  - One person can use up our emails and text messages for an hour, and then nobody else can sign in. The check of Q77 would stop that.

**M7 signed off by:** the founder **on:** 2026-12-28

## 3. Do it with a real server (about an hour, before the first show)

| | Point | How |
| --- | --- | --- |
| [ ] | Merge the pull requests, from 1 upwards | On GitHub. Until then the daily check of packages does not run |
| [ ] | Protect the main branch | GitHub, Settings, Rules: only through a pull request, with green checks. Also switch on Dependabot, secret scanning, code scanning and two-step sign-in |
| [ ] | Set up Supabase as in the [RUNBOOK](RUNBOOK.md#set-up-the-supabase-project) | No line of `npm run supabase:diff` then says `[update]`. Lines with `[remote-only]` are what was set by hand |
| [ ] | Raise the limit for emails to 1,000 an hour, and let a code by text message work for 5 minutes | At Supabase: Authentication, Rate Limits, and the settings for phone numbers. The first one is only possible once there is a mail service. Without one only a few people an hour can sign in |
| [ ] | Wrong passwords are slowed down there too | The command in the [RUNBOOK](RUNBOOK.md#set-up-the-supabase-project), step 7. It sends 60 wrong ones. About 30 are answered with 400, and the others are refused with 429. A phone on mobile data can still sign in |
| [ ] | Two admins with a code on their phone | "Make someone an admin" in the [RUNBOOK](RUNBOOK.md#accounts), for both. Then both sign out, sign in again, and open "Owner dashboard" under Your account. The app asks for the code and takes it |
| [ ] | Put the app on the real host and take it back once | With the [RUNBOOK](RUNBOOK.md), "Deploy" and "Roll back". A person does it |
| [ ] | Bring back a real backup | [RUNBOOK](RUNBOOK.md#restore-drill), "Restore drill". People go on using the app meanwhile. It took ____ minutes. Sign-in and a photo worked, and the drill project is deleted again |
| [ ] | The backups have a place of their own | A bucket that you made by hand, with a key that may only use this bucket. A project for trying things out has another one |
| [ ] | The alarm reaches your phone | A monitor asks `/status` once a minute. Stop the worker for 10 minutes. A message comes |
| [ ] | The database lets enough requests in | At Supabase the pool size is 45 ([RUNBOOK](RUNBOOK.md#connections)) |
| [ ] | The photo process is locked in on the real host | No report "PhotoProcessNotLocked" at Sentry |
| [ ] | Try the page "The site is down at a show" once | The person who is called is ____ |

## 4. Try it with two phones (before the first show)

**All of this needs the app on a real server, so do part 3 first.** A phone only takes an app and news from an address that begins with https. A server for trying things out is good enough. Only the QR codes that you print for a real show need the final address.

**You need** an iPhone, an Android phone, a computer, a second person, twenty slabs and about four hours. And three accounts:

- **The seller,** on the iPhone and on the computer.
- **The buyer,** on the Android phone.
- **An admin,** who is neither of the two, because nobody may decide about their own case. Before you begin, the admin adds a show that is open today: Your account, "Owner dashboard", "Add a show".

Go from top to bottom. Each line needs what was done before.

| | Do this | This has to happen |
| --- | --- | --- |
| | **Begin** | |
| [ ] | iPhone: open the address with `/cards` behind it in Safari and tap the person at the top. Without it you see the website. Do what the app says: put it on the home screen, and open it from there | The icon is on the home screen, with the name of the app |
| [ ] | iPhone: sign in with your email. Go to your mail for the code, and come back | The mail has 8 numbers and no link. The app still waits for the code. Write down whether the iPhone offers to fill it in |
| [ ] | Android: open the address with `/cards` behind it in Chrome and sign in. Then Your account, "Put the app on your home screen" | Chrome asks, and then the icon is there |
| [ ] | Both: Your account, "Confirm it", and type your phone number. Best where the reception is bad | A text message with 6 numbers comes, and the app takes them |
| [ ] | Both: Your account, switch on "News on this phone", and lock the phone | Within a minute "This phone gets your news now" is on the locked screen |
| | **The seller gets ready** | |
| [ ] | iPhone: open a shop. Then Your account, My booths, "Add a show". Choose the show of today, and tap "I will be there" | The Android phone finds the booth under Booths |
| [ ] | Computer: write a list of 40 cards in Excel, one of them for more than $10,000. The page "Add a list" of the app says which columns it needs. Save it as "CSV UTF-8" in your cloud | |
| [ ] | iPhone: choose the list on the page "Add a list", and add the cards. Then Inventory, "Select", "Select all", "Publish", "Everyone, for sale now" | The app says "We found 40 cards", or that you have to save the file on the phone first. At the end the Android phone finds the cards |
| | **Real slabs** | Take some of PSA, BGS, SGC and CGC, old and new ones, and stand where the light is as in a hall |
| [ ] | iPhone: Sell, "Scan a slab". Scan ten slabs one after the other, each with its grade and a price | Each opens once, with the right number. Write down which ones were not read, and of which grader |
| [ ] | The same on the Android phone, with ten others. Try the light and 2x | The same. Tap on "Done": all ten are in the inventory |
| [ ] | Both: "Scan a sealed box", with a box that you have there | It opens once, also when the box stays in front of the camera |
| [ ] | Both: say no to the camera when the phone asks, or switch it off in the settings | A sentence says what to do, and "Use the phone's camera" and "Type the number" still work. Then allow it again |
| [ ] | Both: open a card that has no photo yet, "Front and back". Take both with the camera of the app | After a minute the picture is straight, on a plain ground, and the number under it is right. Compare grade, number and signature with the slab in your hand |
| [ ] | iPhone: lay a slab on a wild pattern, and take its photo. Move a corner with your finger | The app asks whether it fits. Your finger does not cover the corner that you move |
| [ ] | iPhone: take a photo from the library for a card, one that the iPhone made itself | It is taken, upright. No page shows where it was made |
| [ ] | Take the front of one slab for the card of another one | The app says that it shows another number, before it goes on |
| [ ] | Have somebody call you while the camera is on | After the call the camera goes on, or "Try again" does it. What you have typed is still there |
| [ ] | Both: flight mode on, and scan the slabs that are left, two of them with photos. Close the app, open it, and switch flight mode off | All of them are in the inventory, each once, and only your shop sees them. Give one of them its name later, on its page |
| | **An offer at the booth** | |
| [ ] | Lock the iPhone and put it into your pocket. Android: make an offer for a card | The iPhone rings within two minutes. The text names no card, no price and no person. A tap opens the offer |
| [ ] | Android: make a second offer, for another card, and lock the phone. iPhone: accept both offers, two minutes apart. Do not touch the first message on the Android phone | The Android phone rings twice, and only one message is there |
| [ ] | iPhone: open one of the two offers under Deals, tap "Sold for" and then "Yes, sold" | Before the sale both phones say until when the card is held. After it nobody finds the card any more, and the buyer has it under Deals, Purchases |
| | **Without reception** | |
| [ ] | iPhone: flight mode on. Close the app, switch the phone off and on, and open the app | It opens, says "No connection", and has all your cards |
| [ ] | Sell two cards. Tap "2 waiting" at the top, and change one price. Close the app, open it, and lock the phone for ten minutes | Both sales still wait, with the new price |
| [ ] | Flight mode off, and open the app | Both go out by themselves. On the computer, under Deals, Sales, each is there once. Open them: the price is right, and the time is when you tapped |
| [ ] | Both: at a place with very weak reception take front and back of two slabs, and sell another card right after it. Leave the app open | The sale is on the computer under Deals, Sales within about half a minute. All four photos arrive, also when that takes minutes |
| [ ] | Flight mode on, and sell a card on the iPhone. Sell the same card on the computer, for another price. Flight mode off, and tap "1 needs you" | The iPhone says who has sold it, when and for how much. It asks whether it was the same sale |
| [ ] | Flight mode on, and sell one more. On the computer: Your account, "Sign out on all my phones". Flight mode off | The sale goes out, or the iPhone says "Something waits on this phone. Sign in again to send it." and it goes out after that. It is never lost |
| [ ] | Both, with a shop of more than 300 cards: sign in on a phone that has never had the app, with weak reception, and open the inventory. Close the app as soon as it says "The newest 200 of your cards are on this phone." (or another number). Flight mode on, and open the app | The same sentence and the cards are there |
| | **Two people on one phone** | |
| [ ] | Android: sign out. Then write to the buyer from the iPhone | Nothing arrives on the Android phone |
| [ ] | Android: sign in as the seller, in Chrome and with the app open in two tabs. Do the first three lines of "Without reception" once more | You see nothing of the buyer. Each sale is there once |
| [ ] | iPhone, in Safari: sign in as the seller, open a card in the inventory, then another website in the same tab. Sign out in a second tab. Go back in the first tab | Nothing of the seller is there any more. Do not use the app on the home screen for this |
| [ ] | Open Deals on the iPhone. On the computer: Your account, "Sign out on all my phones" | At the next tap at the latest the iPhone shows All cards, and nobody is signed in. Then sign in again on both |
| [ ] | Both: Your account, My booths, "QR code for my booth", "Print it". Scan the paper from two steps away. Then sign in as the buyer again on the Android phone | On the paper are the name of the shop, the code and the address, and no buttons. The code opens the shop. As long as the app says "Do not print this yet", the paper is only for this test (Q90) |
| | **Hands and eyes** | |
| [ ] | Both: search for a card, clear the search, go to the end of the list, open a card and go back. Send a card to somebody with "Share" (three dots) | The keyboard goes away after the search. The list stands at the same place. The link opens the card |
| [ ] | iPhone: write a long message, and scroll while the keyboard is open. Then tap "Sold at booth" on a card of the inventory, type a price, and close it with "No" | The keyboard never covers the field or the button |
| [ ] | iPhone: open one of your cards, type another price, and go back without saving. Open the same card again | It says "Not saved yet.", and your price is there. "Undo my changes" brings the old one back |
| [ ] | iPhone: make a card "Coming soon". Android: tap its heart. iPhone: put the card up for sale | The Android phone says "A card that you follow is for sale now". It works once for each heart: to try it again, take the heart away and tap it again while the card is "Coming soon" |
| [ ] | On the smaller phone: look at the card for more than $10,000 in a list. Open a card that has a photo, and make it larger with two fingers | The price stands in one line. The photo follows your fingers |
| [ ] | iPhone, with VoiceOver on (Settings, Accessibility): tap "Sold at booth" on a card of the inventory and close it with "No". Open an offer whose time runs. Choose a second, short list on the page "Add a list" | It goes on at the button where you were. It reads the time that is left once, and not every second. It reads "We found" and the number of cards |
| [ ] | Android, as the buyer, who has no shop: Watching, "My collection", "Take a picture", and add a raw card and a slab. Then "Show it to everyone", "Share", and send the link to the iPhone. After that "Hide it" | The chat shows the first card. The link opens clean pictures without a price. A few seconds after "Hide it" it opens no more |
| [ ] | Android: show the collection again. iPhone: open the link, tap a card, and make an offer. Android: name another price. iPhone: accept it, and write a message. Android: answer it, and then tap "It is done" | Both phones hear of each step. No price and no offer is on the page. The card is held until a day next week, and after "It is done" it is gone from the collection |
| | **The admin and the server** | |
| [ ] | Android: tap the three dots on a card and report it. The admin takes it down under "Owner dashboard" | Nobody finds the card any more. The seller finds "There is a message from us" behind the bell, reads why, and can answer once |
| [ ] | Android: write to the seller about 21 cards, quickly one after the other | The 21st message has to wait about three minutes, and the app says until when. The iPhone goes on |
| [ ] | The admin opens "Owner dashboard" on a phone without Wi-Fi | "Your network" at the bottom is the number that a page like "what is my IP" shows. When that is a long one with colons, it is the first half of it. Otherwise all visitors would share one limit |
| [ ] | Computer: open a card, and choose a PDF as its photo | The app says that this is not a photo |
| [ ] | Think back: did you read anything about shipping, bids, payment cards or prices for a plan? | No, as long as nobody can pay online |
| [ ] | iPhone: begin to type a message, and put the phone away for an hour. Meanwhile whoever looks after the server puts out another version. Open the app again | What you have typed is still there. After a moment the app says "There is a new version", and "Load it" brings it |

**Later, when people can pay online,** somebody has to try the form for a payment card with a test account at Stripe. What to look at is in the [RUNBOOK](RUNBOOK.md#try-it-with-a-test-account). The first show does not wait for it.
