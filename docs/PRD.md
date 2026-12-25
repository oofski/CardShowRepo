# Card Show Marketplace PRD

Dec 24, 2026 · @Sid Rane

**Final version, December 25, 2026.** \[Decided\] means the founder chose it. \[Proposed\] is a recommended default. \[Open\] still needs an answer.

## 1. Summary

A marketplace for sports card singles and sealed wax that works at card shows and online. Sellers upload inventory, choose what to publish, and sell to people at the booth or at home. It takes DealernetX’s two-sided market and deal tracking and makes them simple enough for single cards.

**Problem (to be confirmed with sellers):** buyers cannot tell which booth has the card they want, sellers wait for the right person to walk by, and pricing is slow.

**Success:** listing many cards is fast, and finding a card and making an offer takes almost no effort.

## 2. Market

| Product | What it does | What we take or beat |
| --- | --- | --- |
| [CardShow](https://getcardshow.com/) | Show-wide search, table numbers, scanning, offers | Closest rival; beat it on deal tracking and simplicity |
| [CaseLink](https://getcaselink.com/) | Inventory, sales, offers before a show | Add online selling |
| [ShowBinder](https://showbinder.co.uk/) | QR code to a seller’s live inventory (Pokémon) | QR per booth |
| [DealernetX](https://www.dealernetx.com/aboutus.php) | Bids and asks on sealed boxes and cases | One market page per item, offer pipeline, seller standards |

Competitor notes come from each company’s own site and were not tested. Reddit could not be searched.

**Why dealers use DealernetX (our reading):** each product has one page with buyers and sellers, recent trades support the price, listing is quick, and every deal is tracked through payment, shipping and rating. Its [rules](https://www.dealernetx.com/adminmulti.php?id=rules) penalize slow or unreliable sellers. We keep all of that. Boxes with one UPC are interchangeable but most cards are not, so single cards are mainly photo listings with offers.

## 3. Users

| User | Needs |
| --- | --- |
| Buyer | Find a card, trust the price, offer or bid, get it |
| Seller | Upload fast, control what is public, close deals, see profit |
| Seller staff | Sell at the booth under the seller’s account |
| Admin | Verify sellers, settle disputes, remove bad listings |
| Show organizer | Set up a show and assign booths |

## 4. Screens \[Decided: card-first and very simple\]

Large photo, short title, big price, clean light layout, one app for phone and web.

| Screen | Contents |
| --- | --- |
| All cards | Grid with search and filters |
| Booths | Booths at a show; open one to see its cards |
| Card page | Front and back photos, price, grade, certificate number, comps, sold history, offer, bid, message |
| Sell | Scan, confirm, price, choose visibility |
| Inventory | Everything owned, with bulk publish and unpublish |
| Deals | Offers, bids, sales, payment, shipping, messages and ratings |

A [clickable prototype](https://claude.ai/artifact/Eizqaih2XuLPif92ACbXgJ) shows these flows with made-up data.

## 5. Requirements

### Catalog and card identity

- **CAT-1** \[Decided\] All sports card brands. Singles have no standard UPC.
- **CAT-2** \[Decided\] Identify cards from the maker’s identification numbers, with Topps as the first model.
- **CAT-3** \[Proposed\] Card ID = brand, year, set, card number, variation and parallel. Serial number, grader, grade and certificate number belong to the individual item.
- **CAT-4** \[Proposed\] Treat the Topps `CODE#CMP` line as a hint for variations, never as a unique key.
- **CAT-5** \[Proposed\] Sealed wax is identified by UPC.

### Inventory

- **LIST-1** \[Decided\] Unlimited uploads.
- **LIST-2** \[Decided\] Items stay private until the seller publishes them.
- **LIST-3** \[Decided\] Sellers can post items live, mark them for the next show, tease them, or take them down.
- **LIST-4** \[Proposed\] Add items by slab scan, UPC scan, spreadsheet or by hand with a photo. Target: 100 slabs in under 10 minutes.
- **LIST-5** \[Proposed\] The seller confirms every scan match. Online listings need real photos.
- **LIST-6** \[Proposed\] Price is an amount or “Ask me.”

### Offers, bids and sales

- **DEAL-1** \[Decided\] Private offers and counteroffers.
- **DEAL-2** \[Decided\] Public bids, under a name or anonymous.
- **DEAL-3** \[Decided\] A feed of sales where buyers can appear anonymous.
- **DEAL-4** \[Decided\] The seller pays shipping by default. Either side can propose other terms.
- **DEAL-5** \[Proposed\] A bidder saves a payment method and can withdraw until the seller accepts. Acceptance reserves the item and charges the bidder, with no second approval.
- **DEAL-6** \[Proposed\] In-person offers expire in 30 minutes, and an accepted one holds the item for 30 minutes.
- **DEAL-7** \[Proposed\] Online offers and bids expire in 48 hours unless changed.
- **DEAL-8** \[Proposed\] Only one buyer can hold an item at a time.
- **DEAL-9** \[Proposed\] Anonymity applies to the public only; the platform knows who everyone is.
- **DEAL-10** \[Proposed\] Offers, bids and messages are for adults (18+).

### Payments and shipping

- **PAY-1** \[Decided\] At a show the buyer pays the seller directly and the seller marks the item sold. No fee.
- **PAY-2** \[Proposed\] Online, a payment provider takes payment and pays the seller after delivery and a 48-hour inspection.
- **PAY-3** \[Proposed\] Shipping needs tracking, plus a signature on high-value cards.

### Trust

- **TRUST-1** \[Decided\] Sellers are verified.
- **TRUST-2** \[Proposed\] Phone and email for everyone; ID and payout account to sell online; a trusted level earned from completed sales.
- **TRUST-3** \[Decided\] No returns unless the card is damaged or fake. \[Proposed\] A wrong card also counts, reported within 48 hours with photos.
- **TRUST-4** \[Decided\] Graded cards are checked against the grader’s records. A match is not proof, because fakes can reuse real certificate numbers ([PSA](https://www.psacard.com/verification/)). Also compare photos and flag duplicates.
- **TRUST-5** \[Proposed\] Two-way ratings, response time and no-show history.

### Comps and seller tools

- **COMP-1** \[Decided\] Comps come from other selling platforms such as Fanatics Collect, and later from our own sales.
- **COMP-2** \[Proposed\] Use a source only with permission or a license. Show source, date and number of sales.
- **SELL-1** \[Proposed\] Cost and profit per item and per show, visible only to the seller.
- **SELL-2** \[Proposed\] Follows, want lists and price alerts.
- **SELL-3** \[Proposed\] Messages are tied to an item or deal. Users can block and report.

## 6. Plans

Prices and limits will be tested and may change. Buying and browsing are free.

| Plan | Value \[Proposed\] | Online fee |
| --- | --- | --- |
| Free | Unlimited uploads, 50 published, offers, bids, basic records | 4%, or processing cost if higher \[Decided: 4%\] |
| $30 a month | Unlimited publishing, bulk scan, booth page, teasers, profit and loss, comps | Processing only |
| $100 a month | Staff logins, profit by show, market trends, advanced alerts, export | Processing only |
| Corporate | Multiple locations, API access, support | Processing only |

Paid plans carry no app fee \[Decided\]. Stripe’s standard US card rate is 2.9% + 30¢ ([pricing](https://stripe.com/pricing)).

## 7. Quality bar \[Proposed\]

- Search results in under one second.
- Booth sales and scans work offline and sync later.
- Cost and profit data never reach other users.
- Card details are held by the payment provider, not by us.

## 8. Build order

The founder, AI tools and an engineering team build it \[Decided\]. Start now without waiting to pick a show \[Decided\].

1. **Backend:** database, accounts, catalog, inventory, search.
2. **Backend:** offers, bids, deals, payments, verification, disputes.
3. **Harden:** tests, security review and fixes.
4. **Front end:** the app screens.
5. **Website:** public pages, plans and sign-up.

Alongside steps 1 and 2, ask about 10 booth sellers whether they will really scan their inventory.

**Out of scope at first:** timed auctions, social feeds, live breaks, international shipping and Pokémon or other TCG.

## 9. Measures \[Proposed\]

7 of 10 pilot sellers want to use it again, 10% of offers become sales, and under 5% of listings are wrongly shown as available.

## 10. Risks

| Risk | Response |
| --- | --- |
| Listing takes too long | Test scan speed first |
| Sold cards still showing | One-tap Sold and server-side holds |
| Fake or damaged cards | Verification, photos, held payout, disputes |
| No licensed price data | Link out until licensed |
| Sales tax and payment liability | Get professional advice before taking payments |
| A rival gets there first | Win on speed and deal tracking |

## 11. Open questions \[Open\]

- [ ] Where does the card checklist database come from?
- [ ] Which comps provider allows this use, and at what cost?
- [ ] What are the budget, team size and launch date?
- [ ] What is the product name?
