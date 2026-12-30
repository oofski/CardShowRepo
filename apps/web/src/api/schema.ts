// Made from apps/api/openapi.json by `npm run client`. Do not edit.

/** Every route, by its method and path. */
export interface Routes {
/** Is the process running? */
'GET /health': {
input: {};
answer: {
status: 'ok';
};
};
/** Can the API serve requests? */
'GET /ready': {
input: {};
answer: {
status: 'ready';
};
};
/** Does everything work, also in the background? */
'GET /status': {
input: {};
answer: {
/** read_only = its disk is nearly full. People can look, and nobody can save anything */
database: 'ok' | 'read_only' | 'down';
/** late = it has done nothing for five minutes */
worker: 'ok' | 'late';
/** late = one is due for more than ten minutes */
jobs: 'ok' | 'late';
};
};
/** Show what is switched on, and the plans */
'GET /v1/settings': {
input: {};
answer: Settings;
};
/** Create the account */
'POST /v1/me': {
input: {body: {
/** With two letters or digits next to each other */
handle: string;
displayName: string;
/** The minimum age that the person has confirmed to have reached */
confirmedAge: 18;
/** The version of the terms that the person has agreed to, as in POST /me/terms. Leave it out when there are no terms */
termsAgreed?: string | undefined;
};};
answer: Me;
};
/** Show the account */
'GET /v1/me': {
input: {};
answer: Me;
};
/** Change the display name */
'PATCH /v1/me': {
input: {body: {
displayName: string;
};};
answer: Me;
};
/** Agree to the terms */
'POST /v1/me/terms': {
input: {body: {
/** The day from which this version holds, such as 2027-03-01. Not later than tomorrow */
version: string;
};};
answer: Me;
};
/** Sign out on all phones */
'POST /v1/me/sign-out': {
input: {};
answer: null;
};
/** Open a seller account */
'POST /v1/seller': {
input: {};
answer: SellerMembership;
};
/** Start or continue the ID and payout check */
'POST /v1/seller/onboarding': {
input: {};
answer: {
url: string;
};
};
/** Show how far the ID and payout check is */
'GET /v1/seller/onboarding': {
input: {};
answer: Payouts;
};
/** Look at the payment provider again */
'POST /v1/seller/refresh': {
input: {};
answer: {
subscription: SellerPlan;
payouts: Payouts;
};
};
/** List the owner and the staff */
'GET /v1/seller/members': {
input: {};
answer: {
members: (SellerMember)[];
};
};
/** Remove someone from the staff */
'DELETE /v1/seller/members/{userId}': {
input: {path: {
userId: string;
};};
answer: null;
};
/** List the pending staff invites */
'GET /v1/seller/invites': {
input: {};
answer: {
invites: (StaffInvite)[];
};
};
/** Invite someone to the staff */
'POST /v1/seller/invites': {
input: {body: {
email: string;
};};
answer: StaffInvite;
};
/** Take back a pending invite */
'DELETE /v1/seller/invites/{inviteId}': {
input: {path: {
inviteId: string;
};};
answer: null;
};
/** List the staff invites for your email address */
'GET /v1/invites': {
input: {};
answer: {
invites: (ReceivedInvite)[];
};
};
/** Join the staff of a seller */
'POST /v1/invites/{inviteId}/accept': {
input: {path: {
inviteId: string;
};};
answer: SellerMembership;
};
/** Look up cards */
'GET /v1/cards': {
input: {query?: {
q?: string | undefined;
sport?: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other' | undefined;
brand?: string | undefined;
year?: string | undefined;
setName?: string | undefined;
cardNumber?: string | undefined;
player?: string | undefined;
makerCode?: string | undefined;
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
cards: (Card)[];
};
};
/** Show a card */
'GET /v1/cards/{cardId}': {
input: {path: {
cardId: string;
};};
answer: Card;
};
/** Search what is for sale */
'GET /v1/listings': {
input: {query?: {
q?: string | undefined;
cardId?: string | undefined;
sealedProductId?: string | undefined;
grader?: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG' | undefined;
grade?: string | undefined;
raw?: 'true' | undefined;
sport?: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other' | undefined;
graded?: 'true' | undefined;
autograph?: 'true' | undefined;
rookie?: 'true' | undefined;
ships?: 'true' | undefined;
priced?: 'true' | undefined;
minPriceCents?: number | undefined;
maxPriceCents?: number | undefined;
minYear?: number | undefined;
maxYear?: number | undefined;
seller?: string | undefined;
showId?: string | undefined;
boothId?: string | undefined;
sort?: 'recommended' | 'newest' | 'price_low' | 'price_high' | undefined;
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
listings: (Listing)[];
total: {
count: number;
/** There are more than count */
isMore: boolean;
};
/** Nothing for otani. Showing ohtani */
corrections: ({
typed: string;
used: (string)[];
})[];
next: string | null;
};
};
/** Show a listing */
'GET /v1/listings/{itemId}': {
input: {path: {
itemId: string;
};};
answer: ListingPage;
};
/** Add an item */
'POST /v1/items': {
input: {body: {
clientId?: string | undefined;
/** Required for someone who belongs to several sellers */
sellerId?: string | undefined;
/** When this card was joined to another one, the item gets the other one: see card.id in the answer */
cardId?: string | undefined;
card?: {
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
/** Topps */
brand: string;
/** 2024, or a season such as 2023-24 */
year: string;
/** Chrome */
setName: string;
/** Leave it out for the base set */
insertName?: string | undefined;
/** As printed. Leave it out when the card has none */
cardNumber?: string | undefined;
/** Image Variation */
variation?: string | undefined;
/** Gold Refractor */
parallel?: string | undefined;
player: string;
/** The CMP code on the back of a Topps card */
makerCode?: string | undefined;
/** Sold by the maker as signed by hand. Not for a printed signature. null = not known */
isAutograph?: boolean | null | undefined;
/** The maker marks it as a rookie card. null = not known */
isRookie?: boolean | null | undefined;
} | undefined;
sealedProductId?: string | undefined;
sealedProduct?: {
/** The barcode. Leave it out when the box has none */
upc?: string | undefined;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
name: string;
boxType: 'hobby_box' | 'jumbo_box' | 'blaster' | 'mega_box' | 'hanger' | 'fat_pack' | 'cello_pack' | 'retail_box' | 'tin' | 'pack' | 'case' | 'factory_set' | 'other';
} | undefined;
slab?: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
certNumber?: string | undefined;
/** As on the label */
grade?: string | undefined;
} | null | undefined;
/** 12/99, or /99 */
serial?: string | null | undefined;
/** null = "Ask me" */
priceCents?: number | null | undefined;
/** Only the owner can set and see it. From the staff it is refused with 403 owner_only */
costCents?: number | null | undefined;
/** A new item ships when this is left out, unless payments are off (GET /settings) */
ships?: boolean | undefined;
};};
answer: Item;
};
/** List the inventory */
'GET /v1/items': {
input: {query?: {
sellerId?: string | undefined;
visibility?: 'private' | 'teaser' | 'next_show' | 'live' | undefined;
isSold?: 'true' | 'false' | undefined;
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
items: (Item)[];
next: string | null;
};
};
/** Show an item */
'GET /v1/items/{itemId}': {
input: {path: {
itemId: string;
};};
answer: Item;
};
/** Change, publish or take down an item */
'PATCH /v1/items/{itemId}': {
input: {path: {
itemId: string;
};
body: {
version: number;
/** When this card was joined to another one, the item gets the other one: see card.id in the answer */
cardId?: string | undefined;
card?: {
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
/** Topps */
brand: string;
/** 2024, or a season such as 2023-24 */
year: string;
/** Chrome */
setName: string;
/** Leave it out for the base set */
insertName?: string | undefined;
/** As printed. Leave it out when the card has none */
cardNumber?: string | undefined;
/** Image Variation */
variation?: string | undefined;
/** Gold Refractor */
parallel?: string | undefined;
player: string;
/** The CMP code on the back of a Topps card */
makerCode?: string | undefined;
/** Sold by the maker as signed by hand. Not for a printed signature. null = not known */
isAutograph?: boolean | null | undefined;
/** The maker marks it as a rookie card. null = not known */
isRookie?: boolean | null | undefined;
} | undefined;
sealedProductId?: string | undefined;
sealedProduct?: {
/** The barcode. Leave it out when the box has none */
upc?: string | undefined;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
name: string;
boxType: 'hobby_box' | 'jumbo_box' | 'blaster' | 'mega_box' | 'hanger' | 'fat_pack' | 'cello_pack' | 'retail_box' | 'tin' | 'pack' | 'case' | 'factory_set' | 'other';
} | undefined;
slab?: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
certNumber?: string | undefined;
/** As on the label */
grade?: string | undefined;
} | null | undefined;
/** 12/99, or /99 */
serial?: string | null | undefined;
/** null = "Ask me" */
priceCents?: number | null | undefined;
/** Only the owner can set and see it. From the staff it is refused with 403 owner_only */
costCents?: number | null | undefined;
/** A new item ships when this is left out, unless payments are off (GET /settings) */
ships?: boolean | undefined;
/** private: only the seller sees it. Everything else is published */
visibility?: 'private' | 'teaser' | 'next_show' | 'live' | undefined;
/** Only the owner can change it, also for a reserved item */
inCollection?: boolean | undefined;
};};
answer: Item;
};
/** Delete an item */
'DELETE /v1/items/{itemId}': {
input: {path: {
itemId: string;
};};
answer: null;
};
/** List what the card of an item was sold for */
'GET /v1/items/{itemId}/comps': {
input: {path: {
itemId: string;
};
query?: {
after?: string | undefined;
limit?: number | undefined;
};};
answer: ItemComps;
};
/** Ask the grader about the number of an own slab */
'POST /v1/items/{itemId}/cert-check': {
input: {path: {
itemId: string;
};};
answer: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
certNumber: string;
/** found does not prove that the slab is real, because fakes copy real numbers: say so with each answer. inactive: the grader has withdrawn it */
status: 'found' | 'not_found' | 'inactive';
/** What the grader says, in the words of our own list when we can read it */
grade: string | null;
/** Whether that is the saved grade. null = we cannot say, so let the person compare */
gradeFits: boolean | null;
};
};
/** Publish or take down many items */
'POST /v1/items/bulk': {
input: {body: {
/** Required for someone who belongs to several sellers */
sellerId?: string | undefined;
itemIds: (string)[];
/** private: only the seller sees it. Everything else is published */
visibility: 'private' | 'teaser' | 'next_show' | 'live';
};};
answer: {
done: (string)[];
refused: ({
itemId: string;
reason: 'not_found' | 'not_available' | 'removed' | 'not_identified' | 'payments_off' | 'photo_required' | 'payouts_required' | 'plan_limit' | 'catalog_conflict';
/** Only with removed: another item of this seller with the same certificate, which we have taken down */
removedItemId?: string;
})[];
};
};
/** Add a photo */
'POST /v1/items/{itemId}/photos': {
input: {path: {
itemId: string;
};
body: {
kind: 'front' | 'back' | 'other';
contentType: 'image/jpeg' | 'image/webp' | 'image/png';
bytes: number;
};};
answer: {
photo: Photo;
upload: {
method: 'PUT';
/** For one upload, within two hours */
url: string;
headers: Record<string, string>;
};
};
};
/** Say that a photo is uploaded */
'POST /v1/items/{itemId}/photos/{photoId}/uploaded': {
input: {path: {
itemId: string;
photoId: string;
};
body: {
/** The outer corners of the slab, or of a card without one, clockwise, in pixels of the upright photo that was uploaded. The first one is the top left of the slab and not of the photo: it decides which way is up. Only a link in a code on the label can still turn the slab */
corners?: [[number, number], [number, number], [number, number], [number, number]] | undefined;
settings?: {
backdrop?: 'catalog' | 'white' | undefined;
shadowIntensity?: number | undefined;
bevelHighlight?: boolean | undefined;
} | undefined;
};};
answer: Photo;
};
/** Set the corners of a card or slab, or change its studio picture */
'PATCH /v1/items/{itemId}/photos/{photoId}': {
input: {path: {
itemId: string;
photoId: string;
};
body: {
/** The outer corners of the slab, or of a card without one, clockwise, in pixels of the upright original. The first one is the top left of the slab and not of the photo: it decides which way is up. Only a link in a code on the label can still turn the slab */
corners?: [[number, number], [number, number], [number, number], [number, number]] | null | undefined;
settings?: {
backdrop?: 'catalog' | 'white' | undefined;
shadowIntensity?: number | undefined;
bevelHighlight?: boolean | undefined;
} | undefined;
};};
answer: Photo;
};
/** Delete a photo */
'DELETE /v1/items/{itemId}/photos/{photoId}': {
input: {path: {
itemId: string;
photoId: string;
};};
answer: null;
};
/** Get the studio picture on white, for other stores */
'POST /v1/items/{itemId}/photos/{photoId}/white': {
input: {path: {
itemId: string;
photoId: string;
};};
answer: {
state: 'ready';
/** The link works for an hour, as long as the picture is there */
url: string;
} | {
state: 'making';
};
};
/** Confirm the certificate number in a photo */
'POST /v1/items/{itemId}/photos/{photoId}/confirm': {
input: {path: {
itemId: string;
photoId: string;
};
body: {
/** The number that the person has seen */
certNumber: string;
};};
answer: Photo;
};
/** Show the collection of somebody */
'GET /v1/collections/{handle}': {
input: {path: {
handle: string;
};
query?: {
after?: string | undefined;
limit?: number | undefined;
};};
answer: Collection;
};
/** Show the own collection */
'GET /v1/me/collection': {
input: {query?: {
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
isShown: boolean;
count: number;
/** People can make an offer for the cards that are only shown there. PATCH /me/collection changes it for all of them, and PATCH /me/collection/cards/{itemId} for one */
takesOffers: boolean;
cards: (Item)[];
next: string | null;
};
};
/** Add a card to the own collection */
'POST /v1/me/collection': {
input: {body: {
clientId?: string | undefined;
/** When this card was joined to another one, the item gets the other one: see card.id in the answer */
cardId?: string | undefined;
card?: {
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
/** Topps */
brand: string;
/** 2024, or a season such as 2023-24 */
year: string;
/** Chrome */
setName: string;
/** Leave it out for the base set */
insertName?: string | undefined;
/** As printed. Leave it out when the card has none */
cardNumber?: string | undefined;
/** Image Variation */
variation?: string | undefined;
/** Gold Refractor */
parallel?: string | undefined;
player: string;
/** The CMP code on the back of a Topps card */
makerCode?: string | undefined;
/** Sold by the maker as signed by hand. Not for a printed signature. null = not known */
isAutograph?: boolean | null | undefined;
/** The maker marks it as a rookie card. null = not known */
isRookie?: boolean | null | undefined;
} | undefined;
sealedProductId?: string | undefined;
sealedProduct?: {
/** The barcode. Leave it out when the box has none */
upc?: string | undefined;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
name: string;
boxType: 'hobby_box' | 'jumbo_box' | 'blaster' | 'mega_box' | 'hanger' | 'fat_pack' | 'cello_pack' | 'retail_box' | 'tin' | 'pack' | 'case' | 'factory_set' | 'other';
} | undefined;
slab?: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
certNumber?: string | undefined;
/** As on the label */
grade?: string | undefined;
} | null | undefined;
/** 12/99, or /99 */
serial?: string | null | undefined;
};};
answer: Item;
};
/** Take offers for the own collection, or none */
'PATCH /v1/me/collection': {
input: {body: {
takesOffers: boolean;
};};
answer: OwnCollection | null;
};
/** Take offers for one card of the own collection, or none */
'PATCH /v1/me/collection/cards/{itemId}': {
input: {path: {
itemId: string;
};
body: {
takesOffers: boolean;
};};
answer: Item;
};
/** Show the own collection to everybody */
'POST /v1/me/collection/show': {
input: {};
answer: OwnCollection | null;
};
/** Hide the own collection from everybody else */
'POST /v1/me/collection/hide': {
input: {};
answer: OwnCollection | null;
};
/** Add items from a spreadsheet */
'POST /v1/items/import': {
input: {query?: {
sellerId?: string | undefined;
sport?: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other' | undefined;
dryRun?: string | undefined;
repeat?: string | undefined;
};
body: string;};
answer: {
imported: number;
/** With windows-1252, look whether names with accents are right */
encoding: string;
ignoredColumns: (string)[];
/** Rows above the header */
skippedRows: number;
warnings: ({
row: number;
column: string;
issue: 'looks_like_a_date' | 'zero_restored' | 'maybe_graded' | 'maybe_autograph' | 'maybe_rookie' | 'known_by_another_name' | 'id_of_another_card' | 'id_of_another_box';
/** What the row becomes, where that is not what it says */
known?: string;
})[];
};
};
/** Add a checklist to the catalog */
'POST /v1/admin/cards/import': {
input: {query: {
source: string;
sport?: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other' | undefined;
dryRun?: string | undefined;
};
body: string;};
answer: {
added: number;
/** Cards that a seller had typed in */
confirmed: number;
/** Cards that came from a list before, with a new value for autograph or rookie */
updated: number;
/** Cards that the catalog had with another player. They stay next to those of the list */
conflicts: ({
row: number;
cardId: string;
})[];
/** Rows that became one card with several players. Look whether that is right */
joined: ({
row: number;
withRow: number;
})[];
/** With windows-1252, look whether names with accents are right */
encoding: string;
ignoredColumns: (string)[];
/** Rows above the header */
skippedRows: number;
warnings: ({
row: number;
column: string;
issue: 'looks_like_a_date' | 'zero_restored' | 'maybe_graded' | 'maybe_autograph' | 'maybe_rookie' | 'known_by_another_name' | 'id_of_another_card' | 'id_of_another_box';
/** What the row becomes, where that is not what it says */
known?: string;
})[];
};
};
/** Read the code of a slab */
'POST /v1/scan/cert': {
input: {body: {
/** Required for someone who belongs to several sellers */
sellerId?: string | undefined;
code: string;
grader?: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG' | undefined;
};};
answer: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
certNumber: string;
/** What the grader says about the number. found does not prove that the slab is real, because fakes copy real numbers. inactive: the grader has withdrawn it. Nothing is checked at the moment */
check: 'not_checked' | 'found' | 'not_found' | 'inactive';
record: {
year: string | null;
brand: string | null;
cardNumber: string | null;
player: string | null;
variety: string | null;
grade: string | null;
} | null;
/** Where a person can look it up at the grader */
page: string;
/** Items of this seller that have it already */
itemIds: (string)[];
};
};
/** Read the barcode of a sealed box */
'POST /v1/scan/upc': {
input: {body: {
/** Required for someone who belongs to several sellers */
sellerId?: string | undefined;
code: string;
/** As the scanner names it: upc_a, ean_13, upc_e, ean_8, itf */
format?: string | undefined;
};};
answer: {
/** 14 digits */
upc: string;
product: SealedProduct | null;
};
};
/** List the shows */
'GET /v1/shows': {
input: {query?: {
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
shows: (Show)[];
next: string | null;
};
};
/** Add a show */
'POST /v1/shows': {
input: {body: {
name: string;
venue: string;
city: string;
/** The state */
region: string;
/** Of the place: America/Chicago. Not CST */
timeZone: string;
/** The official page. Tickets and special hours belong there */
website?: string | null | undefined;
days: ({
/** 2026-03-07 */
date: string;
/** 09:00, when anyone with a ticket gets in */
opens: string;
/** 17:00 */
closes: string;
})[];
/** Who can run this show, besides admins. Only an admin can say so */
organizerHandle?: string | null | undefined;
};};
answer: ManagedShow;
};
/** Show one show */
'GET /v1/shows/{showId}': {
input: {path: {
showId: string;
};};
answer: Show;
};
/** Change or cancel a show */
'PATCH /v1/shows/{showId}': {
input: {path: {
showId: string;
};
body: {
version: number;
name?: string | undefined;
venue?: string | undefined;
city?: string | undefined;
/** The state */
region?: string | undefined;
/** Of the place: America/Chicago. Not CST */
timeZone?: string | undefined;
/** The official page. Tickets and special hours belong there */
website?: string | null | undefined;
days?: ({
/** 2026-03-07 */
date: string;
/** 09:00, when anyone with a ticket gets in */
opens: string;
/** 17:00 */
closes: string;
})[] | undefined;
/** Who can run this show, besides admins. Only an admin can say so */
organizerHandle?: string | null | undefined;
isCancelled?: true | undefined;
};};
answer: ManagedShow;
};
/** List the booths at a show */
'GET /v1/shows/{showId}/booths': {
input: {path: {
showId: string;
};};
answer: {
booths: (Booth)[];
};
};
/** Say that the seller is at a show */
'POST /v1/shows/{showId}/booths': {
input: {path: {
showId: string;
};
body: {
sellerId?: string | undefined;
/** The date of each day that the page of the seller shows. When the show has another day by now, the answer is show_moved, and the seller has to look again */
dates: (string)[];
/** As on the sign. null = not known yet */
tableNumber?: string | null | undefined;
};};
answer: SellerBooth;
};
/** Show a booth */
'GET /v1/booths/{boothId}': {
input: {path: {
boothId: string;
};};
answer: BoothAtShow;
};
/** Change the number of a booth */
'PATCH /v1/booths/{boothId}': {
input: {path: {
boothId: string;
};
body: {
/** As on the sign. null = not known yet */
tableNumber: string | null;
};};
answer: SellerBooth;
};
/** Leave a show, or decline its invitation */
'DELETE /v1/booths/{boothId}': {
input: {path: {
boothId: string;
};};
answer: null;
};
/** List where the seller is next */
'GET /v1/seller/booths': {
input: {query?: {
sellerId?: string | undefined;
isOver?: 'true' | undefined;
};};
answer: {
booths: (SellerBooth)[];
/** Items for the next show, while the seller is not at any show */
itemsWithoutShow: number;
};
};
/** Accept the invitation of a show */
'POST /v1/booths/{boothId}/accept': {
input: {path: {
boothId: string;
};
body: {
/** The date of each day that the page of the seller shows. When the show has another day by now, the answer is show_moved, and the seller has to look again */
dates: (string)[];
};};
answer: SellerBooth;
};
/** List all booths for those who run the show */
'GET /v1/shows/{showId}/roster': {
input: {path: {
showId: string;
};};
answer: {
show: ManagedShow;
booths: (RosterBooth)[];
};
};
/** Invite a seller to the show */
'POST /v1/shows/{showId}/invitations': {
input: {path: {
showId: string;
};
body: {
sellerHandle: string;
/** As on the sign. null = not known yet */
tableNumber?: string | null | undefined;
};};
answer: RosterBooth;
};
/** Confirm or refuse a booth, or give it a number */
'PATCH /v1/shows/{showId}/booths/{boothId}': {
input: {path: {
showId: string;
boothId: string;
};
body: {
decision?: 'confirm' | 'refuse' | undefined;
/** As on the sign. null = not known yet */
tableNumber?: string | null | undefined;
};};
answer: RosterBooth;
};
/** Make an offer */
'POST /v1/items/{itemId}/offers': {
input: {path: {
itemId: string;
};
body: {
/** An id that the app makes. The same one again changes nothing and answers 200 */
clientId?: string | undefined;
/** For the item, without shipping */
amountCents: number;
/** Only online. The seller, when it is left out */
shippingPaidBy?: 'buyer' | 'seller' | undefined;
/** Required when the buyer pays for shipping, and only then */
shippingCents?: number | undefined;
channel: 'booth' | 'online';
/** Required online: the saved card to pay with */
paymentMethodId?: string | undefined;
/** For a card that its owner only shows in their collection. Say before they send it that the two agree themselves how to pay and hand it over, and that the app takes no money and does not hold it */
inCollection?: boolean | undefined;
};};
answer: Offer;
};
/** Show an offer */
'GET /v1/offers/{offerId}': {
input: {path: {
offerId: string;
};};
answer: OfferWithTurns;
};
/** Accept an offer */
'POST /v1/offers/{offerId}/accept': {
input: {path: {
offerId: string;
};
body?: {
/** Only for the buyer, online: the saved card to pay with. Without it, the one of your last offer */
paymentMethodId?: string | undefined;
} | null;};
answer: Offer;
};
/** Answer an offer with other terms */
'POST /v1/offers/{offerId}/counter': {
input: {path: {
offerId: string;
};
body: {
/** An id that the app makes. The same one again changes nothing and answers 200 */
clientId?: string | undefined;
/** For the item, without shipping */
amountCents: number;
/** Only online. The seller, when it is left out */
shippingPaidBy?: 'buyer' | 'seller' | undefined;
/** Required when the buyer pays for shipping, and only then */
shippingCents?: number | undefined;
/** Only for the buyer, online: the saved card to pay with. Without it, the one of your last offer */
paymentMethodId?: string | undefined;
};};
answer: Offer;
};
/** Decline an offer of the other side */
'POST /v1/offers/{offerId}/decline': {
input: {path: {
offerId: string;
};};
answer: Offer;
};
/** Take back an offer of your own side */
'POST /v1/offers/{offerId}/withdraw': {
input: {path: {
offerId: string;
};};
answer: Offer;
};
/** End a hold early */
'POST /v1/reservations/{reservationId}/cancel': {
input: {path: {
reservationId: string;
};};
answer: Offer;
};
/** Say that the buyer has a card that was only shown */
'POST /v1/reservations/{reservationId}/done': {
input: {path: {
reservationId: string;
};};
answer: Offer;
};
/** List your offers and holds */
'GET /v1/deals': {
input: {query: {
tab: 'pending' | 'closed';
as?: 'buyer' | 'seller' | undefined;
sellerId?: string | undefined;
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
deals: (Offer)[];
/** How many open offers wait for your answer, on all pages and for both tabs */
waiting: number;
/** How many of your purchases need another card or your word to the bank, whatever you asked for */
paymentProblems: number;
/** How many sales and purchases wait for you, whatever you asked for: a card to send, a dispute to answer, a card to send back. Show them with GET /sales and open=true: isYourTurn says which */
waitingSales: number;
next: string | null;
};
};
/** Bid on a card or a box */
'POST /v1/bids': {
input: {body: {
/** An id that the app makes */
clientId?: string | undefined;
/** Your open bid for the same thing */
replacesBidId?: string | undefined;
/** This or sealedProductId */
cardId?: string | undefined;
sealedProductId?: string | undefined;
/** Required with a card, and only then. The bid is for exactly this grade */
slab?: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
grade: string;
} | undefined;
amountCents: number;
/** Always ask the person */
isAnonymous: boolean;
/** The saved card to pay with */
paymentMethodId: string;
};};
answer: Bid;
};
/** List your bids */
'GET /v1/bids': {
input: {query: {
tab: 'open' | 'closed';
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
bids: (Bid)[];
next: string | null;
};
};
/** Take back a bid */
'POST /v1/bids/{bidId}/withdraw': {
input: {path: {
bidId: string;
};};
answer: Bid;
};
/** Sell an item to a bidder */
'POST /v1/bids/{bidId}/accept': {
input: {path: {
bidId: string;
};
body: {
itemId: string;
};};
answer: Offer;
};
/** List the bids for what you have */
'GET /v1/seller/bids': {
input: {query?: {
sellerId?: string | undefined;
itemId?: string | undefined;
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
bids: (BidForSeller)[];
/** On all pages */
total: number;
next: string | null;
};
};
/** Show what is asked, bid and paid for a card */
'GET /v1/cards/{cardId}/market': {
input: {path: {
cardId: string;
};};
answer: Market;
};
/** Show what is asked, bid and paid for a sealed box */
'GET /v1/boxes/{boxId}/market': {
input: {path: {
boxId: string;
};};
answer: Market;
};
/** List what a card was sold for */
'GET /v1/cards/{cardId}/comps': {
input: {path: {
cardId: string;
};
query?: {
grader?: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG' | undefined;
grade?: string | undefined;
raw?: 'true' | undefined;
after?: string | undefined;
limit?: number | undefined;
};};
answer: Comps;
};
/** Show what a card was sold for over time */
'GET /v1/cards/{cardId}/sales-history': {
input: {path: {
cardId: string;
};
query: {
range: '30d' | '90d' | '1y';
grader?: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG' | undefined;
grade?: string | undefined;
raw?: 'true' | undefined;
};};
answer: SalesHistory;
};
/** Show what a sealed box was sold for over time */
'GET /v1/boxes/{boxId}/sales-history': {
input: {path: {
boxId: string;
};
query: {
range: '30d' | '90d' | '1y';
};};
answer: SalesHistory;
};
/** List what was sold online */
'GET /v1/feed': {
input: {query?: {
after?: string | undefined;
limit?: number | undefined;
};};
answer: Feed;
};
/** List the pages for search engines */
'GET /v1/sitemap': {
input: {};
answer: Sitemap;
};
/** Mark an item as sold at the booth */
'POST /v1/items/{itemId}/mark-sold': {
input: {path: {
itemId: string;
};
body: {
/** A new one for each sale */
clientId: string;
/** What was paid, which can be 0. Not the asking price */
priceCents: number;
/** Where it was sold, also when that show is over. null = not at a show */
showId: string | null;
/** The accepted offer of the buyer. The only way to say who bought it. An online one only when this sale ends it: the buyer pays at the booth after all */
offerId?: string | undefined;
/** Leave it out for now. A time in the future counts as now */
soldAt?: string | undefined;
/** Whoever has paid for it online gets everything back. Only after sold_online */
cancelsOnlineSale?: boolean | undefined;
};};
answer: BoothSale;
};
/** Pay for a purchase whose payment has failed */
'POST /v1/sales/{saleId}/pay': {
input: {path: {
saleId: string;
};};
answer: {
sale: SaleDetail;
clientSecret: string | null;
};
};
/** Cancel an online sale or purchase */
'POST /v1/sales/{saleId}/cancel': {
input: {path: {
saleId: string;
};};
answer: SaleDetail;
};
/** List sales or purchases */
'GET /v1/sales': {
input: {query: {
as: 'buyer' | 'seller';
sellerId?: string | undefined;
showId?: string | undefined;
open?: 'true' | undefined;
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
sales: (Sale)[];
next: string | null;
};
};
/** Show what was sold today and in the last days */
'GET /v1/seller/sold-lately': {
input: {query: {
sellerId?: string | undefined;
timeZone: string;
};};
answer: {
currency: 'USD';
/** The one of the request, as it is spelled */
timeZone: string;
days: ({
/** 2026-03-07, on the clock of the seller */
date: string;
count: number;
/** All that the buyers paid, with shipping */
revenueCents: number;
})[];
};
};
/** Show a sale or purchase */
'GET /v1/sales/{saleId}': {
input: {path: {
saleId: string;
};};
answer: SaleDetail;
};
/** Show or hide your name on a purchase */
'PATCH /v1/sales/{saleId}': {
input: {path: {
saleId: string;
};
body: {
isAnonymous: boolean;
};};
answer: SaleDetail;
};
/** Say that a card is on its way */
'POST /v1/sales/{saleId}/shipment': {
input: {path: {
saleId: string;
};
body: {
carrier: 'usps' | 'ups' | 'fedex';
/** As typed or scanned. We take out spaces and the ZIP code of the receiver */
trackingNumber: string;
/** The person has ordered a signature from the carrier */
signatureOrdered?: boolean | undefined;
};};
answer: SaleDetail;
};
/** Say that the card is there */
'POST /v1/sales/{saleId}/received': {
input: {path: {
saleId: string;
};};
answer: SaleDetail;
};
/** Begin to save a card */
'POST /v1/me/payment-methods': {
input: {};
answer: {
clientSecret: string;
};
};
/** List your saved cards */
'GET /v1/me/payment-methods': {
input: {};
answer: {
paymentMethods: (PaymentMethod)[];
};
};
/** Remove a saved card */
'DELETE /v1/me/payment-methods/{paymentMethodId}': {
input: {path: {
paymentMethodId: string;
};};
answer: null;
};
/** Show where your cards are sent */
'GET /v1/me/address': {
input: {};
answer: Address;
};
/** Say where your cards are sent */
'PUT /v1/me/address': {
input: {body: {
name: string;
/** Street and number */
line1: string;
/** Apartment, suite */
line2?: string | undefined;
city: string;
/** The state, as TX */
region: string;
/** 75201 or 75201-1234 */
postalCode: string;
};};
answer: Address;
};
/** Add a photo for a dispute */
'POST /v1/sales/{saleId}/evidence': {
input: {path: {
saleId: string;
};
body: {
contentType: 'image/jpeg' | 'image/webp' | 'image/png';
bytes: number;
};};
answer: {
photo: DisputePhoto;
upload: {
method: 'PUT';
/** For one upload, within two hours */
url: string;
headers: Record<string, string>;
};
};
};
/** Say that a photo for a dispute is uploaded */
'POST /v1/sales/{saleId}/evidence/{evidenceId}/uploaded': {
input: {path: {
saleId: string;
evidenceId: string;
};};
answer: DisputePhoto;
};
/** Report a problem with a card */
'POST /v1/sales/{saleId}/dispute': {
input: {path: {
saleId: string;
};
body: {
reason: 'damaged' | 'fake' | 'wrong_item' | 'not_received';
/** For the seller, and for an admin when the two do not agree */
note: string;
};};
answer: SaleDetail;
};
/** Answer a dispute */
'POST /v1/disputes/{disputeId}/answer': {
input: {path: {
disputeId: string;
};
body: {
answer: 'refund' | 'return' | 'contest';
/** The buyer reads it. Required to contest */
note?: string | undefined;
};};
answer: SaleDetail;
};
/** Take back a dispute */
'POST /v1/disputes/{disputeId}/withdraw': {
input: {path: {
disputeId: string;
};};
answer: SaleDetail;
};
/** Rate the other side of a sale */
'POST /v1/sales/{saleId}/rating': {
input: {path: {
saleId: string;
};
body: {
stars: number;
/** Everyone can read what a buyer writes about a seller. Say so next to the field */
comment?: string | undefined;
};};
answer: SaleDetail;
};
/** Read how buyers have rated a seller */
'GET /v1/sellers/{handle}/ratings': {
input: {path: {
handle: string;
};
query?: {
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
/** With one decimal. null = nobody has rated */
average: number | null;
count: number;
/** They show a collection, and it has a card: GET /collections/{handle} */
hasCollection: boolean;
ratings: ({
/** Only to report it. It says nothing about the sale */
id: string;
stars: number;
comment: string | null;
/** 2026-12 */
month: string;
})[];
next: string | null;
};
};
/** Show the plan */
'GET /v1/subscriptions': {
input: {};
answer: SellerPlan;
};
/** Buy a plan */
'POST /v1/subscriptions': {
input: {body: {
plan: 'seller' | 'team';
};};
answer: {
/** Opens private data. Never keep it */
url: string;
expiresAt: string;
};
};
/** Open the page to change the plan or the card */
'POST /v1/subscriptions/portal': {
input: {};
answer: {
/** Opens private data. Never keep it */
url: string;
};
};
/** Cancel the plan */
'POST /v1/subscriptions/cancel': {
input: {};
answer: SellerPlan;
};
/** Show profit and loss */
'GET /v1/seller/pnl': {
input: {query?: {
from?: string | undefined;
to?: string | undefined;
timeZone?: string | undefined;
showId?: string | undefined;
};};
answer: {
sales: {
count: number;
/** All that the buyers paid, with shipping */
revenueCents: number;
/** What was kept of it for card processing and for the app */
feesCents: number;
};
ofKnownCost: {
count: number;
revenueCents: number;
feesCents: number;
costCents: number;
};
/** Sales of items whose cost is not filled in. They are not in the profit */
withoutCost: {
count: number;
revenueCents: number;
feesCents: number;
};
/** The money went back to the buyer. They are in no other number */
refunded: {
count: number;
revenueCents: number;
};
expensesCents: number;
/** ofKnownCost.revenueCents - ofKnownCost.feesCents - ofKnownCost.costCents - expensesCents */
profitCents: number;
currency: 'USD';
/** Everything that is not sold now, whatever the days and the show */
onHand: {
count: number;
costCents: number;
/** How many of them have no cost */
withoutCostCount: number;
};
};
};
/** Show profit and loss for each show */
'GET /v1/seller/pnl/shows': {
input: {query?: {
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
currency: 'USD';
shows: ({
sales: {
count: number;
/** All that the buyers paid, with shipping */
revenueCents: number;
/** What was kept of it for card processing and for the app */
feesCents: number;
};
ofKnownCost: {
count: number;
revenueCents: number;
feesCents: number;
costCents: number;
};
/** Sales of items whose cost is not filled in. They are not in the profit */
withoutCost: {
count: number;
revenueCents: number;
feesCents: number;
};
/** The money went back to the buyer. They are in no other number */
refunded: {
count: number;
revenueCents: number;
};
expensesCents: number;
/** ofKnownCost.revenueCents - ofKnownCost.feesCents - ofKnownCost.costCents - expensesCents */
profitCents: number;
show: {
id: string;
name: string;
startsAt: string;
endsAt: string;
/** America/Chicago */
timeZone: string;
};
})[];
withoutShow: {
sales: {
count: number;
/** All that the buyers paid, with shipping */
revenueCents: number;
/** What was kept of it for card processing and for the app */
feesCents: number;
};
ofKnownCost: {
count: number;
revenueCents: number;
feesCents: number;
costCents: number;
};
/** Sales of items whose cost is not filled in. They are not in the profit */
withoutCost: {
count: number;
revenueCents: number;
feesCents: number;
};
/** The money went back to the buyer. They are in no other number */
refunded: {
count: number;
revenueCents: number;
};
expensesCents: number;
/** ofKnownCost.revenueCents - ofKnownCost.feesCents - ofKnownCost.costCents - expensesCents */
profitCents: number;
};
next: string | null;
};
};
/** Show profit and loss for each sale */
'GET /v1/seller/pnl/items': {
input: {query?: {
from?: string | undefined;
to?: string | undefined;
timeZone?: string | undefined;
showId?: string | undefined;
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
sales: ({
id: string;
item: {
id: string;
/** null = a slab that was sold before anyone named its card */
title: string | null;
};
channel: 'booth' | 'online';
priceCents: number;
/** All that the buyers paid, with shipping */
revenueCents: number;
/** What was kept of it for card processing and for the app */
feesCents: number;
/** null = not known. Fill it in on the item, also now that it is sold */
costCents: number | null;
/** null when the cost is not known */
profitCents: number | null;
currency: 'USD';
/** null = not at a show */
show: {
id: string;
name: string;
} | null;
soldAt: string;
})[];
next: string | null;
};
};
/** List the expenses */
'GET /v1/seller/expenses': {
input: {query?: {
showId?: string | undefined;
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
expenses: (Expense)[];
next: string | null;
};
};
/** Add an expense */
'POST /v1/seller/expenses': {
input: {body: {
clientId?: string | undefined;
/** What it was for, also when that show is over or cancelled. null = no show */
showId: string | null;
/** 2026-03-07 */
spentOn: string;
amountCents: number;
/** Booth at the show */
note: string;
};};
answer: Expense;
};
/** Delete an expense */
'DELETE /v1/seller/expenses/{expenseId}': {
input: {path: {
expenseId: string;
};};
answer: null;
};
/** Write to a seller about an item */
'POST /v1/threads': {
input: {body: {
itemId: string;
/** Plain text, on several lines */
body: string;
/** An id of your own. The same one again adds nothing, and answers 200 */
clientId?: string | undefined;
};};
answer: {
thread: Thread;
message: Message;
};
};
/** List conversations */
'GET /v1/threads': {
input: {query: {
side: 'buying' | 'selling';
sellerId?: string | undefined;
itemId?: string | undefined;
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
threads: (Thread)[];
next: string | null;
};
};
/** Read a conversation */
'GET /v1/threads/{threadId}/messages': {
input: {path: {
threadId: string;
};
query?: {
before?: number | undefined;
after?: number | undefined;
limit?: number | undefined;
};};
answer: {
thread: Thread;
messages: (Message)[];
/** There are more in the direction that you asked for */
isMore: boolean;
};
};
/** Answer in a conversation */
'POST /v1/threads/{threadId}/messages': {
input: {path: {
threadId: string;
};
body: {
/** Plain text, on several lines */
body: string;
/** An id of your own. The same one again adds nothing, and answers 200 */
clientId?: string | undefined;
};};
answer: Message;
};
/** Block the other side of a conversation */
'POST /v1/blocks': {
input: {body: {
threadId: string;
};};
answer: Block;
};
/** List whom you have blocked */
'GET /v1/blocks': {
input: {};
answer: {
blocks: (Block)[];
};
};
/** Take back a block */
'DELETE /v1/blocks/{blockId}': {
input: {path: {
blockId: string;
};};
answer: null;
};
/** Report an item, a message, a person or a rating */
'POST /v1/reports': {
input: {body: {
itemId?: string | undefined;
messageId?: string | undefined;
handle?: string | undefined;
ratingId?: string | undefined;
reason: 'scam' | 'fake' | 'stolen' | 'wrong_card' | 'gone' | 'impersonation' | 'abuse' | 'spam' | 'other';
/** Required for the reason other */
note?: string | undefined;
};};
answer: Report;
};
/** List your news */
'GET /v1/notifications': {
input: {query?: {
unread?: 'true' | undefined;
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
notifications: (Notification)[];
next: string | null;
};
};
/** Count your unread news */
'GET /v1/notifications/count': {
input: {};
answer: {
/** Rows of the list, and not their counts */
unread: number;
/** There are more than 100 */
isMore: boolean;
};
};
/** Mark news as read */
'POST /v1/notifications/read': {
input: {body: {
seen: ({
id: string;
count: number;
})[];
} | {
about: string;
} | {
all: true;
};};
answer: null;
};
/** Get news on this phone while the app is closed */
'POST /v1/me/devices': {
input: {body: {
endpoint: string;
p256dh: string;
auth: string;
};};
answer: Device;
};
/** Get no more news on this phone */
'DELETE /v1/me/devices/{deviceId}': {
input: {path: {
deviceId: string;
};};
answer: null;
};
/** List the cards that you look for */
'GET /v1/wants': {
input: {query?: {
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
wants: (Want)[];
next: string | null;
/** All that you have */
count: number;
/** As many as you can have */
limit: number;
};
};
/** Look for a card */
'POST /v1/wants': {
input: {body: {
cardId?: string | undefined;
card?: {
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
/** Topps */
brand: string;
/** 2024, or a season such as 2023-24 */
year: string;
/** Chrome */
setName: string;
/** Leave it out for the base set */
insertName?: string | undefined;
/** As printed. Leave it out when the card has none */
cardNumber?: string | undefined;
/** Image Variation */
variation?: string | undefined;
/** Gold Refractor */
parallel?: string | undefined;
player: string;
} | undefined;
copy?: 'any' | 'raw' | 'slab' | undefined;
/** Only with copy slab */
grader?: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG' | undefined;
/** As on the label. Only with a grader */
grade?: string | undefined;
/** null = any price */
maxPriceCents?: number | null | undefined;
};};
answer: Want;
};
/** Change the price of a card that you look for */
'PATCH /v1/wants/{wantId}': {
input: {path: {
wantId: string;
};
body: {
/** null = any price */
maxPriceCents: number | null;
};};
answer: Want;
};
/** Stop looking for a card */
'DELETE /v1/wants/{wantId}': {
input: {path: {
wantId: string;
};};
answer: null;
};
/** List what is for sale of what you look for */
'GET /v1/wants/matches': {
input: {query?: {
wantId?: string | undefined;
showId?: string | undefined;
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
matches: ({
/** Which of your wants it fits */
wantIds: (string)[];
/** When you were told, or could find it here. Never from before the want or its price, so it does not say how long the item has been listed */
since: string;
listing: Listing;
})[];
next: string | null;
};
};
/** List what you follow */
'GET /v1/follows': {
input: {query: {
what: 'items' | 'sellers' | 'shows';
sort?: 'newest' | 'moved' | undefined;
market?: 'true' | undefined;
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
follows: ({
id: string;
since: string;
/** What the item was when you followed it */
itemTitle: string | null;
/** Of an item: what it cost when you followed it, or the first price that it got after that. It never changes, so "Up from" and "Down from" compare listing.price.cents with it. null = it has had no price yet, or the listing is another card or another grade than the one that you followed (itemTitle), or you follow it since before version 1.16.0 and it was lost: then say nothing */
firstPriceCents: number | null;
/** Of an item, as it is now. null = it is not for sale any more */
listing: Listing | null;
/** Only when you ask for it. null = the item is not for sale any more, so nobody can say of what it is a copy */
market?: FollowedMarket | null;
seller: PublicSeller | null;
show: Show | null;
})[];
next: string | null;
};
};
/** Follow an item, a seller or a show */
'POST /v1/follows': {
input: {body: {
itemId?: string | undefined;
sellerHandle?: string | undefined;
showId?: string | undefined;
};};
answer: Follow;
};
/** List the ids of all that you follow */
'GET /v1/follows/ids': {
input: {};
answer: {
follows: (Follow)[];
};
};
/** Stop following */
'DELETE /v1/follows/{followId}': {
input: {path: {
followId: string;
};};
answer: null;
};
/** Show what waits for you */
'GET /v1/me/waiting': {
input: {};
answer: Waiting;
};
/** List what you look for at a show */
'GET /v1/shows/{showId}/mine': {
input: {path: {
showId: string;
};};
answer: ShowList;
};
/** List what people want */
'GET /v1/cards/wanted': {
input: {query?: {
sport?: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other' | undefined;
};};
answer: {
cards: (WantedCard)[];
};
};
/** Read what we have decided about you */
'GET /v1/me/notices': {
input: {query?: {
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
notices: (Notice)[];
next: string | null;
};
};
/** Answer a notice */
'POST /v1/me/notices/{noticeId}/answer': {
input: {path: {
noticeId: string;
};
body: {
text: string;
};};
answer: Notice;
};
/** See what waits for an admin */
'GET /v1/admin/overview': {
input: {};
answer: {
waiting: {
/** Reported things, as in GET /admin/reports */
reports: {
count: number;
/** null = nothing waits, or nobody knows since when */
oldestAt: string | null;
};
/** Answers to our notices, as in GET /admin/notices */
answers: {
count: number;
/** null = nothing waits, or nobody knows since when */
oldestAt: string | null;
};
/** As in GET /admin/disputes */
disputes: {
count: number;
/** null = nothing waits, or nobody knows since when */
oldestAt: string | null;
};
/** As in GET /admin/sellers?show=needs_us */
sellers: {
count: number;
/** null = nothing waits, or nobody knows since when */
oldestAt: string | null;
};
};
/** All four together: the number to show */
total: number;
/** Cards that a seller typed in and nobody has checked. Not in total, because it is never urgent */
typedCards: number;
/** The address that this request came from, or the first half of it with IPv6. To see that we count people by their own address and not by that of a machine in front of us */
yourNetwork: string;
};
};
/** See everybody with an account */
'POST /v1/admin/people/search': {
input: {body: {
/** A part of what is searched. A phone number is found however it is typed */
q?: string | undefined;
/** "next" of the page before */
after?: string | undefined;
limit?: number | undefined;
/** locked: those who are locked out */
show?: 'all' | 'shops' | 'locked' | undefined;
};};
answer: {
people: (AdminUserLine)[];
/** On all pages together */
count: number;
next: string | null;
};
};
/** Look up a user */
'GET /v1/admin/users/{handle}': {
input: {path: {
handle: string;
};};
answer: AdminUser;
};
/** Suspend a user, or grant the trusted level */
'PATCH /v1/admin/users/{handle}': {
input: {path: {
handle: string;
};
body: {
status?: 'active' | 'suspended' | undefined;
trusted?: boolean | undefined;
/** Only with suspended, and needed */
reason?: 'scam' | 'fake' | 'stolen' | 'wrong_card' | 'gone' | 'impersonation' | 'abuse' | 'spam' | 'other' | undefined;
/** The person reads it. Needed with suspended, possible with active. Never write that somebody has reported them, or who */
note?: string | undefined;
};};
answer: AdminUser;
};
/** Ask to be let in to the team */
'POST /v1/me/team': {
input: {};
answer: {
isOnTeam: boolean;
/** They have to type the code of a second factor first. Without isOnTeam: ask again after that, and they are on the team. With isOnTeam: their rights do not count before */
needsCode: boolean;
};
};
/** See who is on the team */
'GET /v1/admin/team': {
input: {};
answer: {
team: (TeamMember)[];
};
};
/** Take somebody off the team */
'DELETE /v1/admin/team/{handle}': {
input: {path: {
handle: string;
};};
answer: {
team: (TeamMember)[];
};
};
/** Let somebody in to the team again */
'POST /v1/admin/team/{handle}': {
input: {path: {
handle: string;
};};
answer: {
team: (TeamMember)[];
};
};
/** See whether there is a testing mode */
'GET /v1/admin/testing': {
input: {};
answer: {
isOn: boolean;
};
};
/** Start testing */
'POST /v1/admin/testing': {
input: {};
answer: {
buyer: TestPerson;
seller: TestPerson;
};
};
/** See how the business does */
'GET /v1/admin/business': {
input: {query: {
days?: '7' | '30' | '90' | undefined;
zone: string;
};};
answer: {
from: string;
/** Today on the clock of zone. It is not over yet */
to: string;
period: {
/** Accounts */
newPeople: number;
newShops: number;
/** Cards and boxes that were put up for sale for the first time */
listed: number;
/** A counteroffer belongs to the offer that it answers, and is not counted */
offers: number;
/** On the day when they were sold. Without those that were paid back */
sales: number;
/** What these cards were sold for, without shipping */
salesCents: number;
};
/** The same for as many days right before that */
before: {
/** Accounts */
newPeople: number;
newShops: number;
/** Cards and boxes that were put up for sale for the first time */
listed: number;
/** A counteroffer belongs to the offer that it answers, and is not counted */
offers: number;
/** On the day when they were sold. Without those that were paid back */
sales: number;
/** What these cards were sold for, without shipping */
salesCents: number;
};
/** The period in pieces, the oldest first, also those without anything: days, and for 90 days weeks. The first of these weeks has only 6 days */
slots: ({
from: string;
to: string;
/** Accounts */
newPeople: number;
newShops: number;
/** Cards and boxes that were put up for sale for the first time */
listed: number;
/** A counteroffer belongs to the offer that it answers, and is not counted */
offers: number;
/** On the day when they were sold. Without those that were paid back */
sales: number;
/** What these cards were sold for, without shipping */
salesCents: number;
})[];
now: {
forSale: {
/** What everybody can find, as in GET /listings */
count: number;
/** What they ask together */
askCents: number;
/** Ask me, or coming soon. They are not in askCents */
withoutPrice: number;
};
people: number;
shops: number;
waitlist: number;
};
/** Of the period, by the number of sales. 5 at most */
topShops: ({
handle: string;
displayName: string;
sales: number;
salesCents: number;
})[];
/** The one that is on, or the next one. null = none is planned */
show: Show | null;
};
};
/** See whether everything runs */
'GET /v1/admin/operations': {
input: {};
answer: {
/** As in GET /status */
status: {
/** read_only = its disk is nearly full. People can look, and nobody can save anything */
database: 'ok' | 'read_only' | 'down';
/** late = it has done nothing for five minutes */
worker: 'ok' | 'late';
/** late = one is due for more than ten minutes */
jobs: 'ok' | 'late';
};
photos: {
/** Uploaded, and their pictures are being made or wait for that */
working: number;
/** Since when the oldest of them waits */
oldestAt: string | null;
/** In the last 7 days */
refused: number;
/** All files of the photos of cards */
storedBytes: number;
};
};
};
/** List what should be different in the app */
'GET /v1/admin/changes': {
input: {query?: {
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
changes: (ChangeRequest)[];
next: string | null;
};
};
/** Ask for a change of the app */
'POST /v1/admin/changes': {
input: {body: {
/** A new one for each change */
clientId: string;
/** What should be different, in the words of the owner */
text: string;
place: 'phone' | 'computer' | 'both';
};};
answer: ChangeRequest;
};
/** Correct a change, or say how far it is */
'PATCH /v1/admin/changes/{changeId}': {
input: {path: {
changeId: string;
};
body: {
text?: string | undefined;
place?: 'phone' | 'computer' | 'both' | undefined;
state?: 'new' | 'doing' | 'live' | 'later' | undefined;
/** 1.2.0. Needed with live, and only possible then. It goes when the state changes again */
version?: string | undefined;
/** null takes it away */
answer?: string | null | undefined;
};};
answer: ChangeRequest;
};
/** Delete a change that is new */
'DELETE /v1/admin/changes/{changeId}': {
input: {path: {
changeId: string;
};};
answer: null;
};
/** List what is reported */
'GET /v1/admin/reports': {
input: {query?: {
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
cases: (ReportCase)[];
next: string | null;
};
};
/** Look at a case */
'GET /v1/admin/reports/{reportId}': {
input: {path: {
reportId: string;
};};
answer: AdminCase;
};
/** Read the conversation of a reported message */
'GET /v1/admin/reports/{reportId}/conversation': {
input: {path: {
reportId: string;
};
query?: {
before?: number | undefined;
limit?: number | undefined;
};};
answer: {
/** What the item was when the conversation began */
about: string;
messages: ({
number: number;
from: 'buyer' | 'seller';
writer: PublicSeller;
body: string;
sentAt: string;
})[];
/** There are earlier ones */
isMore: boolean;
};
};
/** Decide a case */
'POST /v1/admin/reports/{reportId}/decision': {
input: {path: {
reportId: string;
};
body: {
/** The open reports that the admin has seen, all of this case. A case never shows more */
reportIds: (string)[];
decision: 'none';
} | {
/** The open reports that the admin has seen, all of this case. A case never shows more */
reportIds: (string)[];
decision: 'remove' | 'warn' | 'suspend';
reason: 'scam' | 'fake' | 'stolen' | 'wrong_card' | 'gone' | 'impersonation' | 'abuse' | 'spam' | 'other';
/** The person reads it. Never write that somebody has reported them, or who. For a message, do not name the conversation */
note: string;
};};
answer: AdminCase;
};
/** List the answers that wait for a decision */
'GET /v1/admin/notices': {
input: {query?: {
after?: string | undefined;
limit?: number | undefined;
status?: 'answered' | undefined;
};};
answer: {
notices: (AdminNotice)[];
next: string | null;
};
};
/** Decide about an answer */
'POST /v1/admin/notices/{noticeId}/decision': {
input: {path: {
noticeId: string;
};
body: {
decision: 'keep' | 'withdraw';
/** The person reads it */
note: string;
};};
answer: AdminNotice;
};
/** Look at an item */
'GET /v1/admin/items/{itemId}': {
input: {path: {
itemId: string;
};};
answer: AdminItem;
};
/** Take an item down */
'POST /v1/admin/items/{itemId}/removal': {
input: {path: {
itemId: string;
};
body: {
reason: 'scam' | 'fake' | 'stolen' | 'wrong_card' | 'gone' | 'impersonation' | 'abuse' | 'spam' | 'other';
/** The person reads it. Never write that somebody has reported them, or who. For a message, do not name the conversation */
note: string;
};};
answer: AdminItem;
};
/** Put an item back */
'DELETE /v1/admin/items/{itemId}/removal': {
input: {path: {
itemId: string;
};
body: {
/** The person reads it */
note: string;
};};
answer: AdminItem;
};
/** Take a rating down */
'POST /v1/admin/ratings/{ratingId}/removal': {
input: {path: {
ratingId: string;
};
body: {
reason: 'scam' | 'fake' | 'stolen' | 'wrong_card' | 'gone' | 'impersonation' | 'abuse' | 'spam' | 'other';
/** The person reads it. Never write that somebody has reported them, or who. For a message, do not name the conversation */
note: string;
};};
answer: AdminRating;
};
/** List cards of the catalog */
'GET /v1/admin/cards': {
input: {query: {
state: 'typed' | 'all';
q?: string | undefined;
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
cards: (AdminListedCard)[];
next: string | null;
};
};
/** Look at a card, and at others that could be the same */
'GET /v1/admin/cards/{cardId}': {
input: {path: {
cardId: string;
};};
answer: AdminCard;
};
/** Correct a card, or confirm it */
'PATCH /v1/admin/cards/{cardId}': {
input: {path: {
cardId: string;
};
body: {
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
/** Topps */
brand: string;
/** 2024, or a season such as 2023-24 */
year: string;
/** Chrome */
setName: string;
/** Leave it out for the base set */
insertName?: string | undefined;
/** As printed. Leave it out when the card has none */
cardNumber?: string | undefined;
/** Image Variation */
variation?: string | undefined;
/** Gold Refractor */
parallel?: string | undefined;
player: string;
/** The CMP code on the back of a Topps card */
makerCode?: string | undefined;
/** Sold by the maker as signed by hand. Not for a printed signature. null = not known */
isAutograph?: boolean | null | undefined;
/** The maker marks it as a rookie card. null = not known */
isRookie?: boolean | null | undefined;
/** Ask "Is there also a card with the old name?" true: there is one, such as the base card of a parallel, or the same card of another year. false: there is none, the name was a mistake. When nobody is sure, true is the careful answer: a want that is moved by mistake cannot be brought back. true also frees the names of cards that were joined to this one before. With true all want lists stay as they are. With false whoever looks for the old name looks for this card from then on. Required for another sport, year, brand, set, insert, number, variation or parallel, and for another player of a card without a number. Otherwise the number says which card it is, and the wants go along */
oldNameExists?: boolean | undefined;
};};
answer: AdminCard;
};
/** Join a card to another one that is the same */
'POST /v1/admin/cards/{cardId}/join': {
input: {path: {
cardId: string;
};
body: {
intoCardId: string;
/** Ask "Is there also a card with the old name?" true: there is one, such as the base card of a parallel, or the same card of another year. false: there is none, the name was a mistake. When nobody is sure, true is the careful answer: a want that is moved by mistake cannot be brought back. true also frees the names of cards that were joined to this one before. When both have the same number and differ in the player at most, as after a list has taken the number of a card, it goes as with false whatever you send: the number says which card it is */
oldNameExists: boolean;
};};
answer: AdminCard;
};
/** List the disputes that wait for an admin */
'GET /v1/admin/disputes': {
input: {query?: {
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
disputes: (WaitingDispute)[];
next: string | null;
};
};
/** Look at a dispute */
'GET /v1/admin/disputes/{disputeId}': {
input: {path: {
disputeId: string;
};};
answer: DisputeCase;
};
/** Decide a dispute */
'POST /v1/admin/disputes/{disputeId}/decision': {
input: {path: {
disputeId: string;
};
body: {
decision: 'refund' | 'return' | 'complete';
/** Both sides read it */
note: string;
};};
answer: DisputeCase;
};
/** Review sellers */
'GET /v1/admin/sellers': {
input: {query: {
show: 'needs_us' | 'trusted' | 'all';
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
sellers: (AdminSeller)[];
next: string | null;
};
};
/** Give a seller a plan without a payment, or take it back */
'PATCH /v1/admin/sellers/{handle}': {
input: {path: {
handle: string;
};
body: {
/** null = only what they pay for */
grantedPlan: 'seller' | 'team' | 'corporate' | null;
};};
answer: {
handle: string;
plan: 'free' | 'seller' | 'team' | 'corporate';
grantedPlan: 'seller' | 'team' | 'corporate' | null;
subscription: Subscription | null;
};
};
/** Hear when the app opens */
'POST /v1/waitlist': {
input: {body: {
email: string;
/** A number of the United States. Leave it out when they typed none */
phone?: string | undefined;
/** Sells cards */
sells?: boolean | undefined;
/** Buys cards */
buys?: boolean | undefined;
/** Runs card shows */
runsShows?: boolean | undefined;
/** A city or a show. Leave it out when they typed none */
place?: string | undefined;
};};
answer: null;
};
/** Count who is on the waitlist */
'GET /v1/admin/waitlist': {
input: {};
answer: {
all: number;
/** With a phone number */
withPhone: number;
sells: number;
buys: number;
runsShows: number;
};
};
/** See who is on the waitlist */
'POST /v1/admin/waitlist/search': {
input: {body: {
/** A part of what is searched. A phone number is found however it is typed */
q?: string | undefined;
/** "next" of the page before */
after?: string | undefined;
limit?: number | undefined;
};};
answer: {
people: (WaitingPerson)[];
/** On all pages together */
count: number;
next: string | null;
};
};
/** Take the whole waitlist */
'POST /v1/admin/waitlist/file': {
input: {};
answer: {
people: number;
csv: string;
};
};
/** Take somebody off the waitlist */
'POST /v1/admin/waitlist/removal': {
input: {body: {
email: string;
};};
answer: {
/** false: nobody with this email is on it */
wasThere: boolean;
};
};
/** Take an event of the payment provider */
'POST /v1/webhooks/stripe': {
input: {};
answer: {
received: true;
};
};
}

export type Address = {
name: string;
/** Street and number */
line1: string;
line2: string | null;
city: string;
/** The state, as TX */
region: string;
/** 75201 or 75201-1234 */
postalCode: string;
};

export type AdminCard = {
card: Card;
/** Of all sellers, private ones too */
items: number;
published: number;
/** Of the same sport and year with the same number, or the same player without one */
similar: (Card)[];
/** Cards that were joined to this one. Their ids still find it. So do their names for a new item or want, until an admin says that there is a card with the old name too, but never in a search */
joined: ({
id: string;
at: string;
})[];
};

export type AdminCase = {
subject: 'item' | 'message' | 'person' | 'rating';
about: AdminPerson;
/** All about this one thing, 1000 at most: the open ones first, then those that are decided, each the oldest first */
reports: ({
id: string;
reason: 'scam' | 'fake' | 'stolen' | 'wrong_card' | 'gone' | 'impersonation' | 'abuse' | 'spam' | 'other' | 'same_cert' | 'photo_of_other';
note: string | null;
/** What everyone saw of the item, the person or the rating at that moment. Of our own check: otherItemId, the item that this one looks like. null for a message, which never changes */
listing: Record<string, unknown> | null;
/** null = our own check */
reporter: {
handle: string;
displayName: string;
/** How many of their reports were decided */
decided: number;
/** How many of those led to something */
upheld: number;
} | null;
createdAt: string;
decision: 'none' | 'removed' | 'warned' | 'suspended' | null;
decidedAt: string | null;
})[];
/** The thing as it is now. null = the seller has deleted the item */
now: {
id: string;
title: string | null;
/** The owner of the seller account */
owner: AdminPerson;
card: Card | null;
sealedProduct: SealedProduct | null;
slab: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
certNumber: string | null;
grade: string | null;
} | null;
serial: string | null;
/** Only with visibility next_show and live. null there = "Ask me" */
priceCents: number | null;
currency: 'USD';
ships: boolean;
visibility: 'private' | 'teaser' | 'next_show' | 'live';
saleState: 'available' | 'reserved' | 'sold' | 'shipped' | 'delivered' | 'completed' | 'disputed' | 'refunded';
firstListedAt: string | null;
/** Everybody sees it in the collection of its owner now, also when it is private */
isInCollection: boolean;
/** null = nobody has taken it down */
removal: {
/** Withdraw it to put this back: POST /admin/notices/{noticeId}/decision */
noticeId: string;
reason: 'scam' | 'fake' | 'stolen' | 'wrong_card' | 'gone' | 'impersonation' | 'abuse' | 'spam' | 'other';
note: string;
at: string;
} | null;
flags: ('cert_not_found' | 'cert_inactive' | 'grade_differs' | 'photo_differs')[];
photos: ({
id: string;
kind: 'front' | 'back' | 'other';
large: string;
thumbnail: string;
cut: Cut;
certCheck: 'match' | 'differs' | 'unreadable' | 'confirmed' | null;
})[];
/** Its last sale, to find it in the database */
saleId: string | null;
/** How many people have reported it so far, open ones too */
earlierReports: number;
subject: 'item';
} | {
from: 'buyer' | 'seller';
body: string;
sentAt: string;
/** What the item was when the conversation began */
about: string;
subject: 'message';
} | {
handle: string;
displayName: string;
status: 'active' | 'suspended';
createdAt: string;
subject: 'person';
} | {
id: string;
/** Which side of the sale wrote it */
from: 'buyer' | 'seller';
about: AdminPerson;
stars: number;
comment: string | null;
visibleAt: string;
/** null = nobody has taken it down */
removal: {
/** Withdraw it to put this back: POST /admin/notices/{noticeId}/decision */
noticeId: string;
reason: 'scam' | 'fake' | 'stolen' | 'wrong_card' | 'gone' | 'impersonation' | 'abuse' | 'spam' | 'other';
note: string;
at: string;
} | null;
subject: 'rating';
} | null;
/** What is published, or shown in a collection, with the same certificate or with a number that a photo shows */
sameCert: (SameCertificate)[];
/** What is possible. Empty when no report is open */
decisions: ('none' | 'remove' | 'warn' | 'suspend')[];
};

export type AdminItem = {
id: string;
title: string | null;
/** The owner of the seller account */
owner: AdminPerson;
card: Card | null;
sealedProduct: SealedProduct | null;
slab: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
certNumber: string | null;
grade: string | null;
} | null;
serial: string | null;
/** Only with visibility next_show and live. null there = "Ask me" */
priceCents: number | null;
currency: 'USD';
ships: boolean;
visibility: 'private' | 'teaser' | 'next_show' | 'live';
saleState: 'available' | 'reserved' | 'sold' | 'shipped' | 'delivered' | 'completed' | 'disputed' | 'refunded';
firstListedAt: string | null;
/** Everybody sees it in the collection of its owner now, also when it is private */
isInCollection: boolean;
/** null = nobody has taken it down */
removal: {
/** Withdraw it to put this back: POST /admin/notices/{noticeId}/decision */
noticeId: string;
reason: 'scam' | 'fake' | 'stolen' | 'wrong_card' | 'gone' | 'impersonation' | 'abuse' | 'spam' | 'other';
note: string;
at: string;
} | null;
flags: ('cert_not_found' | 'cert_inactive' | 'grade_differs' | 'photo_differs')[];
photos: ({
id: string;
kind: 'front' | 'back' | 'other';
large: string;
thumbnail: string;
cut: Cut;
certCheck: 'match' | 'differs' | 'unreadable' | 'confirmed' | null;
})[];
/** What is published, or shown in a collection, with the same certificate or with a number that a photo shows */
sameCert: (SameCertificate)[];
/** Its last sale, to find it in the database */
saleId: string | null;
/** How many people have reported it so far, open ones too */
earlierReports: number;
};

export type AdminListedCard = {
card: Card;
/** null = it comes from a list */
typedBy: PublicSeller | null;
/** Of all sellers, private ones too */
items: number;
published: number;
};

export type AdminNotice = {
id: string;
/** What to open next to it. item_removed: GET /admin/items/{itemId} with item.id. rating_removed: nothing, "rating" has it. warning and suspended: the case of reportId, or GET /admin/users/{handle} when there is none. Each kind can have a reportId, with what people have reported */
kind: 'item_removed' | 'rating_removed' | 'warning' | 'suspended';
reason: 'scam' | 'fake' | 'stolen' | 'wrong_card' | 'gone' | 'impersonation' | 'abuse' | 'spam' | 'other';
note: string | null;
item: {
id: string;
title: string;
} | null;
/** Only with rating_removed */
rating: AdminRating | null;
/** A report that led to it. GET /admin/reports/{reportId} opens the case, also when it is closed. null = an admin did it without deciding a report */
reportId: string | null;
person: AdminPerson;
sentBy: PublicSeller;
/** sent: not answered yet. answered: it waits for a decision. kept and withdrawn */
status: 'sent' | 'answered' | 'kept' | 'withdrawn';
createdAt: string;
answer: {
text: string;
at: string;
} | null;
outcome: {
kept: boolean;
note: string | null;
at: string;
by: PublicSeller | null;
} | null;
/** You are a part of this case. Then note, rating, reportId, answer and the note of the outcome are null, and you cannot decide */
isYours: boolean;
};

export type AdminPerson = {
handle: string;
displayName: string;
status: 'active' | 'suspended';
};

export type AdminRating = {
id: string;
/** Which side of the sale wrote it */
from: 'buyer' | 'seller';
about: AdminPerson;
stars: number;
comment: string | null;
visibleAt: string;
/** null = nobody has taken it down */
removal: {
/** Withdraw it to put this back: POST /admin/notices/{noticeId}/decision */
noticeId: string;
reason: 'scam' | 'fake' | 'stolen' | 'wrong_card' | 'gone' | 'impersonation' | 'abuse' | 'spam' | 'other';
note: string;
at: string;
} | null;
};

export type AdminSeller = {
handle: string;
displayName: string;
status: 'active' | 'suspended';
verificationLevel: number;
plan: 'free' | 'seller' | 'team' | 'corporate';
payouts: {
enabled: boolean;
/** support: Stripe has closed the account, and only a person can help (RUNBOOK) */
need: 'details' | 'review' | 'support' | null;
/** When we last asked Stripe */
checkedAt: string | null;
};
/** Items that are published and not sold */
published: number;
completedOnlineSales: number;
openedAt: string;
};

export type AdminUser = {
id: string;
handle: string;
displayName: string;
status: 'active' | 'suspended';
verificationLevel: number;
/** The decision of an admin. It counts from level 2 */
trusted: boolean;
email: string | null;
emailConfirmed: boolean;
/** +12025550100 */
phone: string | null;
phoneConfirmed: boolean;
createdAt: string;
/** What we have told this person, the newest first, 50 at most */
notices: (AdminNotice)[];
/** About them, or what they sell or wrote. null = this is you or someone you work with */
openReports: number | null;
/** What they buy or sell at the moment, the next deadline first, 100 at most. A suspension ends none of them: the clock or an admin does */
sales: ({
id: string;
side: 'buyer' | 'seller';
title: string;
state: 'reserved' | 'sold' | 'shipped' | 'delivered' | 'disputed' | 'completed' | 'refunded' | 'cancelled';
/** When the clock ends the present state */
dueAt: string | null;
/** What the buyer pays */
amountCents: number;
})[];
seller: {
plan: 'free' | 'seller' | 'team' | 'corporate';
payouts: {
enabled: boolean;
/** support: Stripe has closed the account, and only a person can help (RUNBOOK) */
need: 'details' | 'review' | 'support' | null;
/** When we last asked Stripe */
checkedAt: string | null;
};
/** Items that are published and not sold */
published: number;
completedOnlineSales: number;
/** Those that ended with a refund */
disputesLost: number;
bankCases: number;
rating: RatingSummary | null;
} | null;
/** null = nobody else sees one: GET /collections/{handle} has nothing */
collection: {
cards: number;
} | null;
};

export type AdminUserLine = {
handle: string;
displayName: string;
/** null = none that is confirmed */
email: string | null;
/** +12025550100. null = none that is confirmed */
phone: string | null;
status: 'active' | 'suspended';
/** Of their own */
hasShop: boolean;
/** With boxes. What everybody finds, as in GET /listings, so 0 for somebody locked out */
cardsForSale: number;
createdAt: string;
};

export type Bid = {
id: string;
/** Its page can be 404, when nobody shows a copy any more. Then show the title without a link. The bid can only be withdrawn */
cardId: string | null;
/** One of the two. Its page can be 404, when nobody shows a copy any more. Then show the title without a link. The bid can only be withdrawn */
sealedProductId: string | null;
/** The exact grade. null = a sealed box */
slab: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
grade: string;
} | null;
title: string;
/** All that the bidder pays. The seller pays for shipping */
amountCents: number;
currency: 'USD';
isAnonymous: boolean;
status: 'open' | 'accepted' | 'withdrawn' | 'expired';
/** replaced: a later bid of yours has taken its place. card_corrected: the card was written down wrongly and is another one, so look at it and bid again. suspended: your account was suspended */
endedBecause: 'by_bidder' | 'replaced' | 'time' | 'card_corrected' | 'suspended' | null;
expiresAt: string;
/** When others see it. null = they see it already, or it is over */
shownFrom: string | null;
/** Only of an accepted one: the purchase is in GET /offers/{id}, also when it failed */
offerId: string | null;
createdAt: string;
};

export type BidForSeller = {
id: string;
/** Its page can be 404, when nobody shows a copy any more. Then show the title without a link */
cardId: string | null;
/** One of the two. Its page can be 404, when nobody shows a copy any more. Then show the title without a link */
sealedProductId: string | null;
/** The exact grade. null = a sealed box */
slab: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
grade: string;
} | null;
title: string;
/** All that the bidder pays. The seller pays for shipping */
amountCents: number;
currency: 'USD';
/** null = anonymous. You learn who it is when you accept the bid */
bidder: PublicSeller | null;
/** After all fees, before the postage. Only for the owner of the seller account */
youGetCents: number | null;
/** What you have of it, 10 at most, first those that you can sell now */
items: ({
id: string;
serial: string | null;
certNumber: string | null;
visibility: 'private' | 'teaser' | 'next_show' | 'live';
priceCents: number | null;
/** Why this one cannot be sold to the bid now. removed: we have taken it down, and it cannot be sold: show its "removal", from GET /items/{id}. on_hold: someone has it on hold. not_sold_online: publish it as live, with shipping. When it is that already, the ID and payout check of the seller is missing: GET /seller/onboarding says what it needs, and only the owner can do it. When publishing it is refused with removed, we have taken down another item of this seller with the same certificate, and this one cannot be sold either: show what that answer says. above_price: it costs less than the bid, so raise its price first */
refusal: 'removed' | 'on_hold' | 'not_sold_online' | 'above_price' | null;
})[];
};

export type Block = {
id: string;
person: PublicSeller;
createdAt: string;
};

export type Booth = {
id: string;
/** 214, 214-216, "533, 537", A12 or Lobby. null = not known yet */
tableNumber: string | null;
/** false = the show has not confirmed it */
isConfirmed: boolean;
seller: PublicSeller;
/** What can be seen there. Never the size of the inventory */
itemCount: number;
};

export type BoothAtShow = {
id: string;
/** 214, 214-216, "533, 537", A12 or Lobby. null = not known yet */
tableNumber: string | null;
/** false = the show has not confirmed it */
isConfirmed: boolean;
seller: PublicSeller;
/** What can be seen there. Never the size of the inventory */
itemCount: number;
show: Show;
};

export type BoothSale = {
id: string;
/** Which side you are on */
you: 'buyer' | 'seller';
/** null = a buyer who paid at the booth and whom the app does not know */
other: PublicSeller | null;
channel: 'booth' | 'online';
/** reserved: not paid yet. cancelled: it ended before anyone had paid */
state: 'reserved' | 'sold' | 'shipped' | 'delivered' | 'disputed' | 'completed' | 'refunded' | 'cancelled';
/** failed: the buyer can pay in another way until dueAt. payout_pending: the seller gets the money as soon as the payment provider can pay them. This and paid_out are only for the seller: the buyer reads paid */
paymentState: 'none' | 'processing' | 'failed' | 'cancelling' | 'cancelled' | 'paid' | 'payout_pending' | 'paid_out' | 'refund_pending' | 'refunded';
/** When the present state ends by itself. Show no time while a payment is processing or an admin decides (dispute.status is admin): these waits have no end, and we only look again then */
dueAt: string | null;
endedBecause: 'payment_failed' | 'cancelled_by_buyer' | 'cancelled_by_seller' | 'sold_at_booth' | 'not_shipped' | 'dispute' | 'money_went_back' | null;
priceCents: number;
currency: 'USD';
/** null at a booth */
shippingPaidBy: 'buyer' | 'seller' | null;
/** What the buyer pays for shipping, on top of the price */
shippingCents: number;
/** What the buyer pays in all */
chargedCents: number;
/** Only for the owner of the seller account */
fees: SaleFees | null;
/** Who of the seller sold it. Always null for the buyer */
soldBy: PublicSeller | null;
offerId: string | null;
/** Nothing goes on before you have done something: send the card, answer a dispute, look at a card that came back, or as the buyer send it back. GET /deals counts them as waitingSales */
isYourTurn: boolean;
/** The rest is on the page of the sale */
dispute: {
id: string;
/** check: we look at this sale ourselves. Say no more than that to both sides */
reason: 'damaged' | 'fake' | 'wrong_item' | 'not_received' | 'check';
/** Whom it waits for: the seller, an admin, the buyer (return: send the card back), or both (returning: the card is on its way back) */
status: 'seller' | 'admin' | 'return' | 'returning' | 'closed';
} | null;
item: {
id: string;
/** null = a slab that was sold before anyone named its card */
title: string | null;
/** The front, small. The link works for at least 30 minutes */
photo: string | null;
photoCut: Cut;
};
/** Online: when it was paid */
soldAt: string;
/** null = not at a show */
show: {
id: string;
name: string;
} | null;
/** Someone else had the item on hold or had paid for it online, and the sale has ended that. Tell them */
heldFor: {
handle: string;
displayName: string;
/** The conversation with them */
threadId: string | null;
} | null;
};

export type Card = {
id: string;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
setName: string;
insertName: string;
cardNumber: string;
variation: string;
parallel: string;
player: string;
makerCode: string | null;
/** null = nobody has said */
isAutograph: boolean | null;
/** null = nobody has said */
isRookie: boolean | null;
/** "seller" when nobody has checked it */
source: string;
};

export type ChangeRequest = {
id: string;
text: string;
/** Where it should be different */
place: 'phone' | 'computer' | 'both';
/** new: nobody has begun, and only now its text can change. later: not now */
state: 'new' | 'doing' | 'live' | 'later';
/** The version of the app that brought it. Only with live */
version: string | null;
/** What whoever works on the app says about it */
answer: string | null;
createdAt: string;
madeBy: PublicSeller;
};

export type Collection = {
owner: PublicSeller;
total: number;
cards: (CollectionCard)[];
next: string | null;
};

export type CollectionCard = {
/** To report it: itemId in POST /reports */
id: string;
card: {
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
setName: string;
insertName: string;
cardNumber: string;
variation: string;
parallel: string;
player: string;
/** null = nobody has said */
isAutograph: boolean | null;
/** null = nobody has said */
isRookie: boolean | null;
} | null;
sealedProduct: {
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
name: string;
boxType: 'hobby_box' | 'jumbo_box' | 'blaster' | 'mega_box' | 'hanger' | 'fat_pack' | 'cello_pack' | 'retail_box' | 'tin' | 'pack' | 'case' | 'factory_set' | 'other';
} | null;
/** null = not graded */
slab: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
grade: string | null;
} | null;
/** 12/99, or /99 */
serial: string | null;
/** The front and the back. The link works for at least 30 minutes */
photos: ({
kind: 'front' | 'back' | 'other';
large: string;
thumbnail: string;
cut: Cut;
})[];
/** It is for sale too: GET /listings/{itemId}. null = it is only shown here */
listingId: string | null;
/** Somebody can make an offer for it although it is not for sale: POST /items/{itemId}/offers with inCollection. false says nothing about why, so do not guess */
takesOffers: boolean;
};

export type Comps = {
card: {
id: string;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
setName: string;
insertName: string;
cardNumber: string;
variation: string;
parallel: string;
player: string;
/** null = nobody has said */
isAutograph: boolean | null;
/** null = nobody has said */
isRookie: boolean | null;
};
currency: 'USD';
/** How far back the sales go */
days: number;
sales: ({
/** null = a card without a slab, whose condition nobody knows, or a box */
slab: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
grade: string;
} | null;
/** What the buyer paid, with shipping and without tax */
totalCents: number;
/** The day of the payment, in UTC */
soldOn: string;
/** own = made in this app */
source: 'own';
})[];
/** All sales of the last 365 days, on every page */
count: number;
next: string | null;
elsewhere: {
/** To copy, for a site without a search in its link */
words: string;
sites: ({
/** eBay */
site: string;
url: string;
/** false = the link opens the first page, and the person types the words */
hasSearch: boolean;
})[];
};
};

export type Cut = {
/** card: without a case, or in a sleeve or a toploader */
shape: 'slab' | 'card';
left: number;
top: number;
/** As left, top and height a share of the whole picture, from 0 to 1 */
width: number;
height: number;
/** Width divided by height of the card, as people see it */
aspect: number;
/** Of its round corners, as a share of its width */
radius: number;
} | null;

export type Device = {
id: string;
};

export type Dispute = {
id: string;
/** check: we look at this sale ourselves. Say no more than that to both sides */
reason: 'damaged' | 'fake' | 'wrong_item' | 'not_received' | 'check';
/** What the buyer wrote. null for a check */
note: string | null;
/** Whom it waits for: the seller, an admin, the buyer (return: send the card back), or both (returning: the card is on its way back) */
status: 'seller' | 'admin' | 'return' | 'returning' | 'closed';
/** What the seller said last. none: nothing in time */
answer: 'refund' | 'return' | 'contest' | 'none' | null;
answerNote: string | null;
/** How it ended */
decision: 'refunded' | 'rejected' | 'withdrawn' | 'not_returned' | 'money_went_back' | null;
/** What an admin wrote to both sides */
decisionNote: string | null;
openedAt: string;
closedAt: string | null;
};

export type DisputeCase = {
id: string;
/** check: we look at this sale ourselves. Say no more than that to both sides */
reason: 'damaged' | 'fake' | 'wrong_item' | 'not_received' | 'check';
/** What the buyer wrote. null for a check */
note: string | null;
/** Whom it waits for: the seller, an admin, the buyer (return: send the card back), or both (returning: the card is on its way back) */
status: 'seller' | 'admin' | 'return' | 'returning' | 'closed';
/** What the seller said last. none: nothing in time */
answer: 'refund' | 'return' | 'contest' | 'none' | null;
answerNote: string | null;
/** How it ended */
decision: 'refunded' | 'rejected' | 'withdrawn' | 'not_returned' | 'money_went_back' | null;
/** What an admin wrote to both sides */
decisionNote: string | null;
openedAt: string;
closedAt: string | null;
sale: {
id: string;
title: string | null;
state: 'reserved' | 'sold' | 'shipped' | 'delivered' | 'disputed' | 'completed' | 'refunded' | 'cancelled';
paymentState: 'none' | 'processing' | 'failed' | 'cancelling' | 'cancelled' | 'paid' | 'payout_pending' | 'paid_out' | 'refund_pending' | 'refunded';
dueAt: string | null;
priceCents: number;
chargedCents: number;
soldAt: string | null;
/** Its page is GET /admin/items/{itemId} */
itemId: string;
/** When we took the item down. The seller is then not paid before an admin has decided, and the buyer cannot take a dispute back. When the buyer reports nothing, a check is opened 48 hours after the delivery. null = we have not */
itemRemovedAt: string | null;
};
buyer: DisputePerson;
seller: DisputePerson;
/** Compare it with the page of the carrier */
sentTo: {
city: string;
region: string;
postalCode: string;
};
/** false: the only decisions are refund and complete */
canReturn: boolean;
shipments: ({
direction: 'to_buyer' | 'to_seller';
carrier: 'usps' | 'ups' | 'fedex';
trackingNumber: string;
trackingUrl: string;
shippedAt: string;
deliveredAt: string | null;
deliveredBy: 'receiver' | 'deadline' | null;
signatureRequired: boolean;
/** When the sender corrected this number. null: it is the present one */
replacedAt: string | null;
})[];
photos: (DisputePhoto)[];
/** Answer an open one in the Stripe Dashboard before respondBy */
bankCases: ({
status: 'open' | 'won' | 'lost';
/** The word of the payment provider */
reason: string;
amountCents: number;
respondBy: string | null;
})[];
};

export type DisputePerson = {
handle: string;
displayName: string;
/** A check is also opened when one of the two is suspended */
status: 'active' | 'suspended';
};

export type DisputePhoto = {
id: string;
from: 'buyer' | 'seller';
/** waiting: not uploaded yet. processing: a worker checks it. rejected: see problem */
status: 'waiting' | 'processing' | 'ready' | 'rejected';
problem: string | null;
/** The link works for at least 30 minutes. null = nothing to show */
links: {
large: string;
thumbnail: string;
} | null;
createdAt: string;
};

export type Error = {
error: {
code: string;
message: string;
requestId: string;
details?: ({
path: string;
issue: string;
known?: string;
})[];
};
};

export type Expense = {
id: string;
/** null = not at a show */
show: {
id: string;
name: string;
} | null;
spentOn: string;
amountCents: number;
currency: 'USD';
note: string;
};

export type Feed = {
sales: ({
/** null = a card without a slab, whose condition nobody knows, or a box */
slab: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
grade: string;
} | null;
/** What the buyer paid, with shipping and without tax */
totalCents: number;
/** The day of the payment, in UTC */
soldOn: string;
card: {
id: string;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
setName: string;
insertName: string;
cardNumber: string;
variation: string;
parallel: string;
player: string;
/** null = nobody has said */
isAutograph: boolean | null;
/** null = nobody has said */
isRookie: boolean | null;
} | null;
sealedProduct: {
id: string;
/** 14 digits */
upc: string | null;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
name: string;
boxType: 'hobby_box' | 'jumbo_box' | 'blaster' | 'mega_box' | 'hanger' | 'fat_pack' | 'cello_pack' | 'retail_box' | 'tin' | 'pack' | 'case' | 'factory_set' | 'other';
} | null;
currency: 'USD';
/** null = anonymous. Show no number or colour that would tell two of them apart */
buyer: PublicSeller | null;
/** What was paid the time before for the same card in the same grade, or for the same box. It need not be in this list. null = there is no such sale, or it is a card without a slab */
earlierCents: number | null;
})[];
next: string | null;
/** Whether enough was sold for the bar on All cards: 10 sales in 30 days, today and the days before in UTC, by the payment */
showBar: boolean;
};

export type Follow = {
id: string;
itemId: string | null;
sellerHandle: string | null;
showId: string | null;
};

export type FollowedMarket = {
/** How many copies of the same card in the same grade somebody can buy now, with this one: with a price and not on hold. So it can be 0, and less than asks.count of GET /cards/{id}/market */
copies: number;
/** The lowest price of these. null = there is none, or it is a card without a slab: nobody knows in which condition the others are */
lowestCents: number | null;
/** As of the last full hour. null = nobody bids, and always for a card without a slab */
highestBidCents: number | null;
};

export type Item = {
id: string;
sellerId: string;
card: Card | null;
sealedProduct: SealedProduct | null;
slab: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
certNumber: string | null;
grade: string | null;
/** What the grader says about the number. found does not prove that the slab is real, because fakes copy real numbers. inactive: the grader has withdrawn it. Nothing is checked at the moment */
check: 'not_checked' | 'found' | 'not_found' | 'inactive';
} | null;
serial: string | null;
/** null = "Ask me" */
priceCents: number | null;
/** Only for the owner of the seller account */
costCents?: number | null;
currency: 'USD';
/** private: only the seller sees it. Everything else is published */
visibility: 'private' | 'teaser' | 'next_show' | 'live';
saleState: 'available' | 'reserved' | 'sold' | 'shipped' | 'delivered' | 'completed' | 'disputed' | 'refunded';
/** Sold online too, and not only at the booth */
ships: boolean;
/** Its owner has it in their collection. Everybody sees it there while they show that, also when it is private */
inCollection: boolean;
/** Everybody sees it in the collection of its owner now: GET /collections/{handle}. So also a private item is only as private as that. Say it to whoever takes one down, and to staff too */
isShownInCollection: boolean;
/** The owner takes offers for it while it is only shown in the collection. Whether they take any at all is collection.takesOffers in GET /me */
takesCollectionOffers: boolean;
/** Not null when it was only shown and its owner has said that somebody has it, after this offer: POST /reservations/{id}/done. Then there is no sale of it */
handedOverOfferId: string | null;
photos: (Photo)[];
/** Something to look at. duplicate_cert: the certificate is also on another item. grade_differs: the grader knows it with another grade. photo_differs: a photo shows another certificate */
flags: ('duplicate_cert' | 'cert_not_found' | 'cert_inactive' | 'grade_differs' | 'photo_differs')[];
/** We have taken it down. It stays private and cannot be deleted, but it can be corrected */
removal: {
noticeId: string;
reason: 'scam' | 'fake' | 'stolen' | 'wrong_card' | 'gone' | 'impersonation' | 'abuse' | 'spam' | 'other';
/** From us, as plain text */
note: string;
at: string;
/** Only the owner can, and once: POST /me/notices/{noticeId}/answer */
canAnswer: boolean;
} | null;
/** How many people watch it: "12 people are watching". Only from 3 on, and missing below that, and everywhere as long as we have not told people that we count: then say nothing. Without the shop and those who work there, and only people with a confirmed email address and phone. It is counted once a day, at midnight in UTC, so it does not change when somebody follows the item now. An item that becomes another card, or gets another grade, begins anew */
watchers?: number;
version: number;
createdAt: string;
updatedAt: string;
};

export type ItemComps = {
/** null = it has no name yet, or is a box */
card: {
id: string;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
setName: string;
insertName: string;
cardNumber: string;
variation: string;
parallel: string;
player: string;
/** null = nobody has said */
isAutograph: boolean | null;
/** null = nobody has said */
isRookie: boolean | null;
} | null;
currency: 'USD';
/** How far back the sales go */
days: number;
sales: ({
/** null = a card without a slab, whose condition nobody knows, or a box */
slab: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
grade: string;
} | null;
/** What the buyer paid, with shipping and without tax */
totalCents: number;
/** The day of the payment, in UTC */
soldOn: string;
/** own = made in this app */
source: 'own';
})[];
/** All sales of the last 365 days, on every page */
count: number;
next: string | null;
elsewhere: {
/** To copy, for a site without a search in its link */
words: string;
sites: ({
/** eBay */
site: string;
url: string;
/** false = the link opens the first page, and the person types the words */
hasSearch: boolean;
})[];
};
};

export type Listing = {
id: string;
/** teaser: coming soon. next_show: at the next show of the seller */
visibility: 'teaser' | 'next_show' | 'live';
card: {
id: string;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
setName: string;
insertName: string;
cardNumber: string;
variation: string;
parallel: string;
player: string;
/** null = nobody has said */
isAutograph: boolean | null;
/** null = nobody has said */
isRookie: boolean | null;
} | null;
sealedProduct: {
id: string;
/** 14 digits */
upc: string | null;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
name: string;
boxType: 'hobby_box' | 'jumbo_box' | 'blaster' | 'mega_box' | 'hanger' | 'fat_pack' | 'cello_pack' | 'retail_box' | 'tin' | 'pack' | 'case' | 'factory_set' | 'other';
} | null;
/** null = not graded */
slab: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
grade: string | null;
} | null;
/** 12/99, or /99 */
serial: string | null;
price: {
/** A teaser is always coming_soon */
state: 'amount' | 'ask' | 'coming_soon';
cents: number | null;
};
currency: 'USD';
/** Sold online too, and not only at the booth */
ships: boolean;
/** Another buyer has it reserved */
isOnHold: boolean;
/** How many people watch it: "12 people are watching". Only from 3 on, and missing below that, and everywhere as long as we have not told people that we count: then say nothing. Without the shop and those who work there, and only people with a confirmed email address and phone. It is counted once a day, at midnight in UTC, so it does not change when somebody follows the item now. An item that becomes another card, or gets another grade, begins anew */
watchers?: number;
seller: PublicSeller;
/** Where it is or will be, the next show first. A next_show item only has several when these shows overlap, and then only the seller knows where it is */
booths: ({
id: string;
/** null = not known yet */
tableNumber: string | null;
/** false = only the seller says so */
isConfirmed: boolean;
show: {
id: string;
name: string;
startsAt: string;
endsAt: string;
/** America/Chicago */
timeZone: string;
};
})[];
/** The front. The links work for an hour */
photo: {
large: string;
thumbnail: string;
cut: Cut;
} | null;
};

export type ListingPage = {
id: string;
/** teaser: coming soon. next_show: at the next show of the seller */
visibility: 'teaser' | 'next_show' | 'live';
card: {
id: string;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
setName: string;
insertName: string;
cardNumber: string;
variation: string;
parallel: string;
player: string;
/** null = nobody has said */
isAutograph: boolean | null;
/** null = nobody has said */
isRookie: boolean | null;
} | null;
sealedProduct: {
id: string;
/** 14 digits */
upc: string | null;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
name: string;
boxType: 'hobby_box' | 'jumbo_box' | 'blaster' | 'mega_box' | 'hanger' | 'fat_pack' | 'cello_pack' | 'retail_box' | 'tin' | 'pack' | 'case' | 'factory_set' | 'other';
} | null;
slab: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
grade: string | null;
certNumber: string | null;
} | null;
/** 12/99, or /99 */
serial: string | null;
price: {
/** A teaser is always coming_soon */
state: 'amount' | 'ask' | 'coming_soon';
cents: number | null;
};
currency: 'USD';
/** Sold online too, and not only at the booth */
ships: boolean;
/** Another buyer has it reserved */
isOnHold: boolean;
/** How many people watch it: "12 people are watching". Only from 3 on, and missing below that, and everywhere as long as we have not told people that we count: then say nothing. Without the shop and those who work there, and only people with a confirmed email address and phone. It is counted once a day, at midnight in UTC, so it does not change when somebody follows the item now. An item that becomes another card, or gets another grade, begins anew */
watchers?: number;
seller: {
handle: string;
displayName: string;
/** By buyers, after online sales. null = nobody has rated this seller yet */
rating: RatingSummary | null;
/** They show a collection, and it has a card: GET /collections/{handle} */
hasCollection: boolean;
};
/** Where it is or will be, the next show first. A next_show item only has several when these shows overlap, and then only the seller knows where it is */
booths: ({
id: string;
/** null = not known yet */
tableNumber: string | null;
/** false = only the seller says so */
isConfirmed: boolean;
show: {
id: string;
name: string;
startsAt: string;
endsAt: string;
/** America/Chicago */
timeZone: string;
};
})[];
/** The front. The links work for an hour */
photo: {
large: string;
thumbnail: string;
cut: Cut;
} | null;
photos: ({
kind: 'front' | 'back' | 'other';
large: string;
thumbnail: string;
cut: Cut;
})[];
};

export type ManagedShow = {
id: string;
name: string;
venue: string;
city: string;
/** The state */
region: string;
/** America/Chicago */
timeZone: string;
/** The official page */
website: string | null;
/** The first opening */
startsAt: string;
/** The last closing */
endsAt: string;
/** date, opens and closes are on the clock of the show. Show them as they are */
days: ({
/** 2026-03-07 */
date: string;
/** 09:00, when anyone with a ticket gets in */
opens: string;
/** 17:00 */
closes: string;
opensAt: string;
closesAt: string;
})[];
/** From the first opening to the last closing, nights included */
isOn: boolean;
isOver: boolean;
isCancelled: boolean;
/** Only the sellers in this app who said that they are there */
boothCount: number;
/** Runs this show. null = only admins do */
organizer: PublicSeller | null;
version: number;
};

export type Market = {
card: {
id: string;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
setName: string;
insertName: string;
cardNumber: string;
variation: string;
parallel: string;
player: string;
/** null = nobody has said */
isAutograph: boolean | null;
/** null = nobody has said */
isRookie: boolean | null;
} | null;
sealedProduct: {
id: string;
/** 14 digits */
upc: string | null;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
name: string;
boxType: 'hobby_box' | 'jumbo_box' | 'blaster' | 'mega_box' | 'hanger' | 'fat_pack' | 'cello_pack' | 'retail_box' | 'tin' | 'pack' | 'case' | 'factory_set' | 'other';
} | null;
currency: 'USD';
/** Bids show as they were then. They change every 60 minutes */
bidsShownAt: string;
/** By grader, the best grade first, cards without a slab last. Never add up two grades */
grades: ({
/** null = a card without a slab, whose condition nobody knows, or a box */
slab: {
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG';
grade: string;
} | null;
asks: {
/** Also those without a price and those on hold */
count: number;
/** Without those on hold. null = none of the others says a price. A teaser never does */
lowestCents: number | null;
};
bids: {
/** All of them, also those that are not in highest */
count: number;
/** The highest first, and only the first few */
highest: ({
amountCents: number;
/** null = anonymous. Show no number or colour that would tell two of them apart */
bidder: PublicSeller | null;
})[];
};
sales: {
/** In the last 365 days */
count: number;
lastCents: number | null;
lastSoldOn: string | null;
/** Half of the prices are between low and high. null = too few sellers. Then show the single sales of GET /cards/{id}/comps. A box has none: show lastCents, lastSoldOn and count */
typical: {
lowCents: number;
medianCents: number;
highCents: number;
/** It is made of the newest sale of so many sellers */
sellers: number;
/** The day of the payment, in UTC */
since: string;
} | null;
};
})[];
};

export type Me = {
id: string;
handle: string;
displayName: string;
/** Only when confirmed */
email: string | null;
/** Only when confirmed */
phone: string | null;
/** 0 = new, 1 = email and phone, 2 = also ID and payout account, 3 = trusted */
verificationLevel: number;
isAdmin: boolean;
/** Whether they have typed the code of a second factor in the last 12 hours. A refresh of the access token does not count. An admin without one has no more rights than everyone else, and gets 403 second_factor_required: ask for the code */
hasSecondFactor: boolean;
/** The seller accounts they own or work for */
sellers: (SellerMembership)[];
/** The cards that they keep. null = none yet, see POST /me/collection */
collection: OwnCollection | null;
/** The newest version of the terms that they have agreed to. null = none */
termsAgreed: string | null;
createdAt: string;
};

export type Message = {
id: string;
/** 1, 2, 3 in each conversation */
number: number;
from: 'buyer' | 'seller';
/** Who of the seller wrote it. Only the side of the seller sees this */
writtenBy: PublicSeller | null;
/** Plain text as someone typed it, never HTML. Show line breaks, and do not make links clickable */
body: string;
sentAt: string;
};

export type Notice = {
id: string;
/** What we have done. warning: nothing yet. suspended: the account is locked */
kind: 'item_removed' | 'rating_removed' | 'warning' | 'suspended';
reason: 'scam' | 'fake' | 'stolen' | 'wrong_card' | 'gone' | 'impersonation' | 'abuse' | 'spam' | 'other';
/** From us, as plain text */
note: string;
/** Only with item_removed. null also when the seller has deleted it since */
item: {
id: string;
title: string;
} | null;
/** Only with rating_removed: what the person had written, so that they know which one it was */
rating: {
stars: number;
comment: string | null;
/** What was sold */
itemTitle: string;
} | null;
createdAt: string;
/** Once */
canAnswer: boolean;
answer: {
text: string;
at: string;
} | null;
/** null = nobody has decided about an answer yet */
outcome: {
/** true: it stays as it is. false: we have taken it back. An item then stays private until the seller publishes it again */
kept: boolean;
note: string | null;
at: string;
} | null;
};

export type Notification = {
id: string;
/** item_cheaper: something you follow is cheaper, or for sale now. The text says which */
kind: 'offer_received' | 'offer_countered' | 'offer_accepted' | 'offer_declined' | 'offer_ended' | 'hold_ended' | 'bid_received' | 'bid_accepted' | 'bid_ended' | 'sale_paid' | 'payment_failed' | 'sale_cancelled' | 'sale_shipped' | 'sale_delivered' | 'sale_completed' | 'sale_refunded' | 'dispute' | 'message_received' | 'want_offered' | 'item_cheaper' | 'seller_listed' | 'show_changed' | 'booth_changed' | 'staff_invited' | 'notice';
/** What has happened, in English. It has no card, amount or name, as on a locked phone. Only an admin reads the name of somebody who is new on their team */
text: string;
/** What it is about: a card, a show or a seller. null = several things, or it is not public any more */
title: string | null;
/** How often it has happened since you have read it last */
count: number;
/** Your side of the deal. seller: for sellerId. null = it is about no deal */
as: 'buyer' | 'seller' | null;
/** The seller that you work for, when it is about them */
sellerId: string | null;
opens: {
/** offer: GET /offers/{id}. sale: GET /sales/{id}. thread: GET /threads/{id}/messages. listing: GET /listings/{id}. want_matches: GET /wants/matches. seller: GET /listings?seller={id}. show: GET /shows/{id}. booth: GET /seller/booths. invites: GET /invites. seller_bids: GET /seller/bids. bids: GET /bids?tab=closed. notice: GET /me/notices */
what: 'offer' | 'sale' | 'thread' | 'listing' | 'want_matches' | 'seller' | 'show' | 'booth' | 'invites' | 'seller_bids' | 'bids' | 'notice';
/** For a seller their handle. null = a whole list opens, or there is nothing to see any more */
id: string | null;
};
/** The last time */
happenedAt: string;
isRead: boolean;
};

export type Offer = {
id: string;
/** Which side you are on */
you: 'buyer' | 'seller';
other: {
handle: string;
displayName: string;
/** How others have rated them, as a seller or as a buyer. null = nobody has yet */
rating: RatingSummary | null;
};
/** null for the buyer when the item is not public any more or the two cannot write to each other, unless they hold or bought it. With inCollection always null for the buyer, because no listing shows it */
itemId: string | null;
/** What the item was when the offer was made */
title: string;
/** The front, small. The link works for at least 30 minutes */
photo: string | null;
photoCut: Cut;
/** booth: you meet and pay there. online: it is sent. With inCollection it is booth too, although there is none */
channel: 'booth' | 'online';
/** For a card that its owner only showed in their collection. The two agree themselves how to pay and hand it over: say that the app takes no money and does not hold it. The owner ends it with POST /reservations/{id}/done */
inCollection: boolean;
/** For the item, without shipping */
amountCents: number;
currency: 'USD';
/** null at a booth */
shippingPaidBy: 'buyer' | 'seller' | null;
/** What the buyer pays for shipping, on top of the amount */
shippingCents: number;
madeBy: 'buyer' | 'seller';
status: 'open' | 'accepted' | 'countered' | 'declined' | 'withdrawn' | 'expired';
/** other_accepted: the seller has accepted another offer or a bid for the item. It can be a bid of the same buyer, so do not say that someone else has it */
expiredBecause: 'time' | 'other_accepted' | 'sold' | 'price_lowered' | 'item_changed' | 'unavailable' | null;
expiresAt: string;
/** You can accept, counter or decline it. When it is false and the offer is open, you can withdraw it */
isYourTurn: boolean;
/** The offer that this one answers */
parentOfferId: string | null;
/** The bid that a seller accepted. Such an offer is accepted from the beginning */
bidId: string | null;
/** Only of an accepted offer. The item is held for the buyer while it is active */
hold: {
id: string;
isActive: boolean;
/** null = until it is paid */
expiresAt: string | null;
endedBecause: 'expired' | 'cancelled_by_buyer' | 'cancelled_by_seller' | 'sold' | 'sold_to_other' | 'payment_failed' | null;
} | null;
/** Where the item is now, so where the two meet. Only at a booth, and only while the offer is open or the item is on hold for the buyer. null = it is not at a show that is on (any more), or the seller is at two shows now and only they know at which one it is: ask them */
booth: {
id: string;
/** null = not known yet */
tableNumber: string | null;
/** false = only the seller says so */
isConfirmed: boolean;
show: {
id: string;
name: string;
startsAt: string;
endsAt: string;
/** America/Chicago */
timeZone: string;
};
} | null;
/** You can say that the buyer has it: POST /reservations/{id}/done. Only for the side of the owner, with inCollection. Also after the time of the hold, as long as nobody else has it and it is not for sale */
canBeDone: boolean;
/** What came of it: online from the moment when it was accepted, and at the booth when the buyer has bought it with this offer. Then it does not matter how the hold ended */
sale: {
id: string;
/** reserved: not paid yet. cancelled: it ended before anyone had paid */
state: 'reserved' | 'sold' | 'shipped' | 'delivered' | 'disputed' | 'completed' | 'refunded' | 'cancelled';
/** failed: the buyer can pay in another way until payBy. none: paid at the booth. payout_pending and paid_out: only for the seller, and the buyer reads paid */
paymentState: 'none' | 'processing' | 'failed' | 'cancelling' | 'cancelled' | 'paid' | 'payout_pending' | 'paid_out' | 'refund_pending' | 'refunded';
/** Only while it is not paid */
payBy: string | null;
/** Only for the buyer. declined: try another card. confirm: the bank wants to ask you. Both with POST /sales/{id}/pay */
problem: 'declined' | 'confirm' | null;
} | null;
/** What the seller gets after all fees, with the shipping that the buyer pays. An estimate with your present plan until the offer is accepted, and fixed after that. Only for the owner of the seller account, and null with inCollection */
youGetCents: number | null;
/** What the item costs now. Only for the seller, and null for the buyer, without a price or with inCollection */
askingPriceCents: number | null;
/** Who of the seller made this offer or answered it. A block does not change it. Always null for the buyer */
handledBy: PublicSeller | null;
/** The conversation about it */
threadId: string | null;
/** The two can still write to each other. A hold goes on when they cannot */
canWrite: boolean;
createdAt: string;
};

export type OfferWithTurns = {
id: string;
/** Which side you are on */
you: 'buyer' | 'seller';
other: {
handle: string;
displayName: string;
/** How others have rated them, as a seller or as a buyer. null = nobody has yet */
rating: RatingSummary | null;
};
/** null for the buyer when the item is not public any more or the two cannot write to each other, unless they hold or bought it. With inCollection always null for the buyer, because no listing shows it */
itemId: string | null;
/** What the item was when the offer was made */
title: string;
/** The front, small. The link works for at least 30 minutes */
photo: string | null;
photoCut: Cut;
/** booth: you meet and pay there. online: it is sent. With inCollection it is booth too, although there is none */
channel: 'booth' | 'online';
/** For a card that its owner only showed in their collection. The two agree themselves how to pay and hand it over: say that the app takes no money and does not hold it. The owner ends it with POST /reservations/{id}/done */
inCollection: boolean;
/** For the item, without shipping */
amountCents: number;
currency: 'USD';
/** null at a booth */
shippingPaidBy: 'buyer' | 'seller' | null;
/** What the buyer pays for shipping, on top of the amount */
shippingCents: number;
madeBy: 'buyer' | 'seller';
status: 'open' | 'accepted' | 'countered' | 'declined' | 'withdrawn' | 'expired';
/** other_accepted: the seller has accepted another offer or a bid for the item. It can be a bid of the same buyer, so do not say that someone else has it */
expiredBecause: 'time' | 'other_accepted' | 'sold' | 'price_lowered' | 'item_changed' | 'unavailable' | null;
expiresAt: string;
/** You can accept, counter or decline it. When it is false and the offer is open, you can withdraw it */
isYourTurn: boolean;
/** The offer that this one answers */
parentOfferId: string | null;
/** The bid that a seller accepted. Such an offer is accepted from the beginning */
bidId: string | null;
/** Only of an accepted offer. The item is held for the buyer while it is active */
hold: {
id: string;
isActive: boolean;
/** null = until it is paid */
expiresAt: string | null;
endedBecause: 'expired' | 'cancelled_by_buyer' | 'cancelled_by_seller' | 'sold' | 'sold_to_other' | 'payment_failed' | null;
} | null;
/** Where the item is now, so where the two meet. Only at a booth, and only while the offer is open or the item is on hold for the buyer. null = it is not at a show that is on (any more), or the seller is at two shows now and only they know at which one it is: ask them */
booth: {
id: string;
/** null = not known yet */
tableNumber: string | null;
/** false = only the seller says so */
isConfirmed: boolean;
show: {
id: string;
name: string;
startsAt: string;
endsAt: string;
/** America/Chicago */
timeZone: string;
};
} | null;
/** You can say that the buyer has it: POST /reservations/{id}/done. Only for the side of the owner, with inCollection. Also after the time of the hold, as long as nobody else has it and it is not for sale */
canBeDone: boolean;
/** What came of it: online from the moment when it was accepted, and at the booth when the buyer has bought it with this offer. Then it does not matter how the hold ended */
sale: {
id: string;
/** reserved: not paid yet. cancelled: it ended before anyone had paid */
state: 'reserved' | 'sold' | 'shipped' | 'delivered' | 'disputed' | 'completed' | 'refunded' | 'cancelled';
/** failed: the buyer can pay in another way until payBy. none: paid at the booth. payout_pending and paid_out: only for the seller, and the buyer reads paid */
paymentState: 'none' | 'processing' | 'failed' | 'cancelling' | 'cancelled' | 'paid' | 'payout_pending' | 'paid_out' | 'refund_pending' | 'refunded';
/** Only while it is not paid */
payBy: string | null;
/** Only for the buyer. declined: try another card. confirm: the bank wants to ask you. Both with POST /sales/{id}/pay */
problem: 'declined' | 'confirm' | null;
} | null;
/** What the seller gets after all fees, with the shipping that the buyer pays. An estimate with your present plan until the offer is accepted, and fixed after that. Only for the owner of the seller account, and null with inCollection */
youGetCents: number | null;
/** What the item costs now. Only for the seller, and null for the buyer, without a price or with inCollection */
askingPriceCents: number | null;
/** Who of the seller made this offer or answered it. A block does not change it. Always null for the buyer */
handledBy: PublicSeller | null;
/** The conversation about it */
threadId: string | null;
/** The two can still write to each other. A hold goes on when they cannot */
canWrite: boolean;
createdAt: string;
/** The whole negotiation, the first offer first */
turns: (Offer)[];
};

export type OwnCollection = {
/** What its cards belong to. A shop, when it stands in sellers too */
sellerId: string;
/** Everybody can look at it: GET /collections/{handle} */
isShown: boolean;
/** Cards, also those that only the person sees */
count: number;
/** People can make an offer for the cards that are only shown there. PATCH /me/collection changes it for all of them, and PATCH /me/collection/cards/{itemId} for one */
takesOffers: boolean;
};

export type ParcelAddress = {
name: string;
line1: string;
line2: string | null;
city: string;
/** The state */
region: string;
postalCode: string;
country: 'US';
};

export type PaymentMethod = {
id: string;
/** visa */
brand: string;
last4: string;
expMonth: number;
expYear: number;
};

export type Payouts = {
/** We can pay the seller, so they can sell online */
enabled: boolean;
/** details: send them to POST /seller/onboarding again, also while enabled is still true. review: they can only wait. support: they have to write to us */
need: 'details' | 'review' | 'support' | null;
};

export type Photo = {
id: string;
kind: 'front' | 'back' | 'other';
/** waiting: not uploaded yet. processing: a worker makes the picture. rejected: see problem */
status: 'waiting' | 'processing' | 'ready' | 'rejected';
problem: string | null;
/** The link works for at least 30 minutes. null = nothing to show */
links: {
large: string;
thumbnail: string;
/** The front or back of a card as it was uploaded, with everything around it. null = there is none, or it cannot be shown at the moment */
original: string | null;
} | null;
cut: Cut;
/** As a person has set them. null = we look for them */
corners: [[number, number], [number, number], [number, number], [number, number]] | null;
settings: {
backdrop: 'catalog' | 'white';
shadowIntensity: number;
bevelHighlight: boolean;
} | null;
/** Only for the front and back of a slab */
checks: {
/** set or found: there is a studio picture. unsure or not_found: the pictures show the whole photo. Ask the person to set the corners */
cornerState: 'set' | 'found' | 'unsure' | 'not_found';
/** The outer corners of the slab, or of a card without one, clockwise, in pixels of the upright original, from the top left of the slab. When unsure, a guess to start from, in the order of the photo: let the person turn the slab */
foundCorners: [[number, number], [number, number], [number, number], [number, number]] | null;
/** Reasons to take the photo again. The person can keep it */
warnings: ('too_small' | 'blurred' | 'no_label' | 'glare' | 'grainy')[];
} | null;
/** Whether the code in this photo has the number of the item. It does not prove that the slab is real. unreadable: ask the person to compare the number, and then call "confirm". differs: a new photo or another number is needed */
certCheck: 'match' | 'differs' | 'unreadable' | 'confirmed' | null;
createdAt: string;
};

export type PublicSeller = {
handle: string;
displayName: string;
};

export type RatingSummary = {
/** 1 to 5 stars, with one decimal */
average: number;
count: number;
};

export type ReceivedInvite = {
id: string;
sellerHandle: string;
sellerName: string;
expiresAt: string;
};

export type Report = {
id: string;
createdAt: string;
};

export type ReportCase = {
/** The first open report. It opens the case */
reportId: string;
subject: 'item' | 'message' | 'person' | 'rating';
/** Empty when isYours */
reasons: ('scam' | 'fake' | 'stolen' | 'wrong_card' | 'gone' | 'impersonation' | 'abuse' | 'spam' | 'other' | 'same_cert' | 'photo_of_other')[];
/** How many have an open report about it */
people: number;
/** Our own check has found it */
foundByUs: boolean;
since: string;
/** The owner of the seller account, or who wrote the message or the rating */
about: AdminPerson;
/** Of an item. null when it is deleted or private now: its reports say what it was */
title: string | null;
/** You are a part of this case. Another admin has to look at it */
isYours: boolean;
};

export type RosterBooth = {
id: string;
/** invited: the seller has not accepted yet. claimed: the show has not confirmed it. Everyone sees a booth that is claimed or confirmed */
status: 'invited' | 'claimed' | 'confirmed' | 'refused';
/** 214, 214-216, "533, 537", A12 or Lobby. null = not known yet */
tableNumber: string | null;
seller: PublicSeller;
/** Another seller has named the same number. Some share a booth */
sharesTable: boolean;
};

export type Sale = {
id: string;
/** Which side you are on */
you: 'buyer' | 'seller';
/** null = a buyer who paid at the booth and whom the app does not know */
other: PublicSeller | null;
channel: 'booth' | 'online';
/** reserved: not paid yet. cancelled: it ended before anyone had paid */
state: 'reserved' | 'sold' | 'shipped' | 'delivered' | 'disputed' | 'completed' | 'refunded' | 'cancelled';
/** failed: the buyer can pay in another way until dueAt. payout_pending: the seller gets the money as soon as the payment provider can pay them. This and paid_out are only for the seller: the buyer reads paid */
paymentState: 'none' | 'processing' | 'failed' | 'cancelling' | 'cancelled' | 'paid' | 'payout_pending' | 'paid_out' | 'refund_pending' | 'refunded';
/** When the present state ends by itself. Show no time while a payment is processing or an admin decides (dispute.status is admin): these waits have no end, and we only look again then */
dueAt: string | null;
endedBecause: 'payment_failed' | 'cancelled_by_buyer' | 'cancelled_by_seller' | 'sold_at_booth' | 'not_shipped' | 'dispute' | 'money_went_back' | null;
priceCents: number;
currency: 'USD';
/** null at a booth */
shippingPaidBy: 'buyer' | 'seller' | null;
/** What the buyer pays for shipping, on top of the price */
shippingCents: number;
/** What the buyer pays in all */
chargedCents: number;
/** Only for the owner of the seller account */
fees: SaleFees | null;
/** Who of the seller sold it. Always null for the buyer */
soldBy: PublicSeller | null;
offerId: string | null;
/** Nothing goes on before you have done something: send the card, answer a dispute, look at a card that came back, or as the buyer send it back. GET /deals counts them as waitingSales */
isYourTurn: boolean;
/** The rest is on the page of the sale */
dispute: {
id: string;
/** check: we look at this sale ourselves. Say no more than that to both sides */
reason: 'damaged' | 'fake' | 'wrong_item' | 'not_received' | 'check';
/** Whom it waits for: the seller, an admin, the buyer (return: send the card back), or both (returning: the card is on its way back) */
status: 'seller' | 'admin' | 'return' | 'returning' | 'closed';
} | null;
item: {
id: string;
/** null = a slab that was sold before anyone named its card */
title: string | null;
/** The front, small. The link works for at least 30 minutes */
photo: string | null;
photoCut: Cut;
};
/** Online: when it was paid */
soldAt: string;
/** null = not at a show */
show: {
id: string;
name: string;
} | null;
};

export type SaleDetail = {
id: string;
/** Which side you are on */
you: 'buyer' | 'seller';
/** null = a buyer who paid at the booth and whom the app does not know */
other: PublicSeller | null;
item: {
id: string;
/** null = a slab whose card nobody has named */
title: string | null;
/** The front, small. The link works for at least 30 minutes. null for the buyer once it is refunded or cancelled */
photo: string | null;
photoCut: Cut;
};
channel: 'booth' | 'online';
/** reserved: not paid yet. cancelled: it ended before anyone had paid */
state: 'reserved' | 'sold' | 'shipped' | 'delivered' | 'disputed' | 'completed' | 'refunded' | 'cancelled';
/** failed: the buyer can pay in another way until dueAt. payout_pending: the seller gets the money as soon as the payment provider can pay them. This and paid_out are only for the seller: the buyer reads paid */
paymentState: 'none' | 'processing' | 'failed' | 'cancelling' | 'cancelled' | 'paid' | 'payout_pending' | 'paid_out' | 'refund_pending' | 'refunded';
/** Only for the buyer. declined: try another card. confirm: the bank wants to ask you. Both with POST /sales/{id}/pay */
paymentProblem: 'declined' | 'confirm' | null;
/** When the present state ends by itself. Show no time while a payment is processing or an admin decides (dispute.status is admin): these waits have no end, and we only look again then */
dueAt: string | null;
endedBecause: 'payment_failed' | 'cancelled_by_buyer' | 'cancelled_by_seller' | 'sold_at_booth' | 'not_shipped' | 'dispute' | 'money_went_back' | null;
priceCents: number;
currency: 'USD';
/** null at a booth */
shippingPaidBy: 'buyer' | 'seller' | null;
/** What the buyer pays for shipping, on top of the price */
shippingCents: number;
/** What the buyer pays in all */
chargedCents: number;
/** Only for the owner of the seller account */
fees: SaleFees | null;
/** Online: when it was paid. null before */
soldAt: string | null;
completedAt: string | null;
show: {
id: string;
name: string;
} | null;
/** Who of the seller sold it. Always null for the buyer */
soldBy: PublicSeller | null;
offerId: string | null;
/** The conversation about it */
threadId: string | null;
/** What you can do now. ship: also a buyer who sends a card back. report_problem: the card is damaged, fake or another one, and needs a photo. refund, take_back and contest: answer the dispute */
actions: ('pay' | 'cancel' | 'ship' | 'correct_tracking' | 'confirm_received' | 'add_photo' | 'report_problem' | 'report_not_received' | 'refund' | 'take_back' | 'contest' | 'withdraw' | 'rate')[];
/** For the buyer until the sale is over. For the seller from the payment until the 48 hours after the delivery are over, or there is a dispute */
shipTo: ParcelAddress | null;
/** Where the buyer has to send the card back. Only for the buyer, while they have to */
returnTo: ParcelAddress | null;
shipment: Shipment | null;
/** The card on its way back to the seller */
returnShipment: Shipment | null;
dispute: Dispute | null;
/** For a dispute. Your own, and those of the other side once there is one. Empty when the sale is over */
photos: (DisputePhoto)[];
/** The buyer has asked their bank for the money. When the seller is not paid yet, that waits for the bank. The rest goes on, but a card can only be sent while "ship" is in actions */
isBankDisputeOpen: boolean;
/** What everyone else reads about the buyer once the sale is completed: "anonymous", or their name. Only the buyer changes it, with PATCH /sales/{id}. It means nothing for a sale at a booth */
isAnonymous: boolean;
ratings: {
yours: {
stars: number;
comment: string | null;
} | null;
/** null until both have rated, or the time is over */
theirs: {
stars: number;
comment: string | null;
/** To report it */
id: string;
} | null;
hasOtherRated: boolean;
/** null = this sale cannot be rated yet, or never */
until: string | null;
};
};

export type SaleFees = {
/** What the card payment costs */
processingCents: number;
appFeeCents: number;
/** What the seller gets */
sellerCents: number;
};

export type SalesHistory = {
card: {
id: string;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
setName: string;
insertName: string;
cardNumber: string;
variation: string;
parallel: string;
player: string;
/** null = nobody has said */
isAutograph: boolean | null;
/** null = nobody has said */
isRookie: boolean | null;
} | null;
sealedProduct: {
id: string;
/** 14 digits */
upc: string | null;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
name: string;
boxType: 'hobby_box' | 'jumbo_box' | 'blaster' | 'mega_box' | 'hanger' | 'fat_pack' | 'cello_pack' | 'retail_box' | 'tin' | 'pack' | 'case' | 'factory_set' | 'other';
} | null;
currency: 'USD';
/** Whole days in UTC: 30d is today and the 29 days before. 1y is 365 days */
range: '30d' | '90d' | '1y';
/** The first day that counts, in UTC */
from: string;
/** Today, in UTC */
to: string;
/** All sales of these days, also those that are not in points */
count: number;
/** Of all of them. null = there is no sale */
highCents: number | null;
lowCents: number | null;
/** The highest price of the newest day with a sale, the same as the first of points. lastCents of the market page is the last sale by time, so it can be another price of that day: show only one of them */
last: {
/** What the buyer paid, with shipping and without tax */
totalCents: number;
/** The day of the payment, in UTC */
soldOn: string;
} | null;
/** The newest day first, and within a day the highest price first */
points: ({
/** The day of the payment, in UTC */
soldOn: string;
/** What the buyer paid, with shipping and without tax */
totalCents: number;
/** own = made in this app */
source: 'own';
})[];
/** How many sales are not in points: the older ones, and of the oldest day in points the lowest prices */
leftOut: number;
};

export type SameCertificate = {
id: string;
title: string | null;
seller: AdminPerson;
firstListedAt: string | null;
};

export type SealedProduct = {
id: string;
/** 14 digits */
upc: string | null;
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
name: string;
boxType: 'hobby_box' | 'jumbo_box' | 'blaster' | 'mega_box' | 'hanger' | 'fat_pack' | 'cello_pack' | 'retail_box' | 'tin' | 'pack' | 'case' | 'factory_set' | 'other';
source: string;
};

export type SellerBooth = {
id: string;
/** invited: the seller has not accepted yet. claimed: the show has not confirmed it. Everyone sees a booth that is claimed or confirmed */
status: 'invited' | 'claimed' | 'confirmed' | 'refused';
/** 214, 214-216, "533, 537", A12 or Lobby. null = not known yet */
tableNumber: string | null;
show: Show;
};

export type SellerMember = {
userId: string;
handle: string;
displayName: string;
role: 'owner' | 'staff';
since: string;
};

export type SellerMembership = {
sellerId: string;
role: 'owner' | 'staff';
plan: 'free' | 'seller' | 'team' | 'corporate';
payoutsEnabled: boolean;
/** The owner, whose name the shop has */
seller: PublicSeller;
};

export type SellerPlan = {
plan: 'free' | 'seller' | 'team' | 'corporate';
/** granted: we gave it, for nothing */
from: 'free' | 'subscription' | 'granted';
/** null = nothing is paid for */
subscription: Subscription | null;
published: {
/** Can be above the limit after a change to a smaller plan */
count: number;
/** null = no limit */
limit: number | null;
};
};

export type Settings = {
/** false: nobody can pay online at the moment, and whatever begins with it is refused with 409 payments_off. Hide saving a card, the address, bidding and accepting bids, online offers, "ships" of items and listings, the ID and payout check, and buying a plan. Sellers and buyers meet at the booth: offers there, holds, sold cards, messages, want lists, search and photos work as always. What had begun before goes on, so still show purchases, online sales, online offers, bids, saved cards and a paid plan where there are any */
onlinePayments: boolean;
/** Ask whether they are that old, and send it as confirmedAge in POST /me */
minimumAge: number;
/** The smallest first. They count too while nobody can buy one: then we give them */
plans: ({
plan: 'free' | 'seller' | 'team' | 'corporate';
/** null = agreed with each seller */
monthlyPriceCents: number | null;
/** null = no limit */
publishedItemLimit: number | null;
/** Of the price of an item that is sold online. 400 = 4% */
appFeeBps: number;
staffLogins: boolean;
profitReport: boolean;
profitByShow: boolean;
})[];
/** What taking a payment costs, and the seller pays. It is a part of the app fee where there is one, and when it is more than that fee, the seller pays only this */
processing: {
/** Of the whole charge, with shipping. 290 = 2.9% */
rateBps: number;
fixedCents: number;
};
/** How long something lasts, for a sentence before there is one. What has begun has its own end */
times: {
/** An offer at the booth */
boothOfferMinutes: number;
/** To buy at the booth what was accepted */
boothHoldMinutes: number;
onlineOfferMinutes: number;
bidMinutes: number;
/** An offer for a card that is only shown in a collection */
collectionOfferMinutes: number;
/** So long such a card is held once the two have agreed */
collectionHoldMinutes: number;
/** To report a problem, from the delivery */
inspectionMinutes: number;
/** From when it was sent. Only then a buyer can say that it never came */
notReceivedAfterMinutes: number;
/** For the seller to answer a problem */
disputeAnswerMinutes: number;
/** To rate the other side */
ratingMinutes: number;
};
/** So long an email stays on the waitlist */
waitlistDays: number;
/** applicationServerKey for PushManager.subscribe(), see POST /me/devices. null = do not offer news while the app is closed */
pushKey: string | null;
/** The graders that can be asked about the number of a slab now: POST /items/{itemId}/cert-check. Offer it for no other one */
graderChecks: ('PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG')[];
};

export type Shipment = {
carrier: 'usps' | 'ups' | 'fedex';
/** null once the sale is over, like the link */
trackingNumber: string | null;
/** The public page of the carrier */
trackingUrl: string | null;
shippedAt: string;
deliveredAt: string | null;
/** deadline: nobody said anything for so long that it counts as delivered */
deliveredBy: 'receiver' | 'deadline' | null;
signatureRequired: boolean;
/** Only for whoever sent it: ask them to look at the number again. It is only a hint */
looksWrong: boolean | null;
};

export type Show = {
id: string;
name: string;
venue: string;
city: string;
/** The state */
region: string;
/** America/Chicago */
timeZone: string;
/** The official page */
website: string | null;
/** The first opening */
startsAt: string;
/** The last closing */
endsAt: string;
/** date, opens and closes are on the clock of the show. Show them as they are */
days: ({
/** 2026-03-07 */
date: string;
/** 09:00, when anyone with a ticket gets in */
opens: string;
/** 17:00 */
closes: string;
opensAt: string;
closesAt: string;
})[];
/** From the first opening to the last closing, nights included */
isOn: boolean;
isOver: boolean;
isCancelled: boolean;
/** Only the sellers in this app who said that they are there */
boothCount: number;
};

export type ShowList = {
/** By the number of the booth, those without a number last, at most 200. Each item once, also when they both follow it and look for it. What is on hold is missing, also for them: see holds */
cards: ({
/** null = they do not follow it */
followId: string | null;
/** Which entries of their want list it fits. Empty = they only follow it */
wantIds: (string)[];
/** The most that they would pay by these entries: "Want list, up to". null = any price, or no entry fits */
maxPriceCents: number | null;
/** With all booths where it is. The one at this show has the show of the request */
listing: Listing;
})[];
/** What is on hold for them at this show, the one that ends first on top. When its seller is at two shows now, only GET /me/waiting has it, without a booth */
holds: (Offer)[];
};

export type Sitemap = {
cards: (string)[];
boxes: (string)[];
collections: (string)[];
};

export type StaffInvite = {
id: string;
email: string;
expiresAt: string;
};

export type Subscription = {
plan: 'seller' | 'team';
/** For a month. It can be an older price than the present one */
priceCents: number;
currency: 'USD';
/** past_due: the last renewal could not be paid, and the plan stays until payBefore. stopped: it does not count at the moment */
state: 'active' | 'past_due' | 'stopped';
/** null while something is not paid */
paidUntil: string | null;
/** It is cancelled and ends then. null = it goes on */
endsAt: string | null;
payBefore: string | null;
};

export type TeamMember = {
handle: string;
displayName: string;
/** null = none that is confirmed */
email: string | null;
/** suspended: they have no rights until it is over */
status: 'active' | 'suspended';
/** When they got the rights last. null = by hand, and nobody has written it down */
since: string | null;
/** null = they are on the team */
takenOffAt: string | null;
/** An authenticator app is set up. Without one their rights do not count */
hasSecondStep: boolean;
/** Microsoft knows this account by its email. false: once they are taken off, they can still join with another account and a work email, until their account at Microsoft is closed */
isFromMicrosoft: boolean;
isYou: boolean;
};

export type TestPerson = {
/** Goes into the address: /v1/testing/{id}/me in place of /v1/me */
id: string;
handle: string;
displayName: string;
/** Made up. For an invite to the team of a shop */
email: string;
};

export type Thread = {
id: string;
/** null for the buyer when the item is not public any more, or canWrite is false */
itemId: string | null;
/** What the item was when the conversation began */
about: string;
/** Which side you are on */
you: 'buyer' | 'seller';
/** The other side: the seller, or the buyer */
other: PublicSeller;
/** false = neither side can write or make offers any more. Nobody learns why */
canWrite: boolean;
/** Your side has blocked the other one */
isBlockedByYou: boolean;
/** null = there is only an offer so far */
lastMessage: Message | null;
};

export type Waiting = {
/** The number for the menu: all that waits for this person as a buyer and for their own collection. The offers and holds in offers, the purchases in sales and the conversations in threads, also those that are not in the lists */
count: number;
/** At most 20, the one that ends first on top: by expiresAt while it is open, by hold.expiresAt after that, by sale.payBy for a payment. As a buyer: offers that the seller has countered, what is on hold for them at a booth or from a collection, and purchases whose payment has failed (sale.problem). For cards of their own collection: offers to answer, and cards on hold for somebody else (canBeDone). A purchase that is being paid is not in it, and nothing about a shop */
offers: (Offer)[];
/** Purchases where they have to do something: a card to send back. At most 20, and none as long as nobody can pay online */
sales: (Sale)[];
/** Conversations with messages that they have not read, the last one first, at most 20: as a buyer, and about cards of their own collection. A conversation is read with POST /notifications/read and its id as about */
threads: ({
id: string;
/** null for the buyer when the item is not public any more, or canWrite is false */
itemId: string | null;
/** What the item was when the conversation began */
about: string;
/** Which side you are on */
you: 'buyer' | 'seller';
/** The other side: the seller, or the buyer */
other: PublicSeller;
/** false = neither side can write or make offers any more. Nobody learns why */
canWrite: boolean;
/** Your side has blocked the other one */
isBlockedByYou: boolean;
/** null = there is only an offer so far */
lastMessage: Message | null;
/** How many messages they have not read. lastMessage is the last one */
unread: number;
})[];
/** Their own open offers, that wait for the other side: as a buyer, and what they have countered for a card of their collection. Not in count */
theirs: {
count: number;
/** The 5 that end first */
offers: (Offer)[];
};
/** Only how much waits in the shops that they own or work for: offers to answer, sales with something to do, and conversations with unread messages. Not in count, and 0 without a shop */
inShop: number;
/** All shows that are on now. When none is on, only the next one. A cancelled one never */
shows: (Show)[];
};

export type WaitingDispute = {
id: string;
saleId: string;
title: string | null;
priceCents: number;
reason: 'damaged' | 'fake' | 'wrong_item' | 'not_received' | 'check';
/** none: the seller did not answer in time */
answer: 'refund' | 'return' | 'contest' | 'none' | null;
openedAt: string;
buyer: DisputePerson;
seller: DisputePerson;
};

export type WaitingPerson = {
/** Nobody has checked whose it is */
email: string;
/** +12025550100 */
phone: string | null;
/** The form asked for these three and for the place until 1.0.22 */
sells: boolean;
buys: boolean;
runsShows: boolean;
place: string | null;
/** Somebody with an account has confirmed this email */
hasAccount: boolean;
/** When they joined */
createdAt: string;
};

export type Want = {
id: string;
title: string;
card: {
sport: 'baseball' | 'basketball' | 'football' | 'hockey' | 'soccer' | 'golf' | 'tennis' | 'boxing' | 'mma' | 'wrestling' | 'racing' | 'cricket' | 'multi_sport' | 'other';
brand: string;
year: string;
setName: string;
insertName: string;
cardNumber: string;
variation: string;
parallel: string;
player: string;
};
/** null = this card is not in the catalog with this player. It is found as soon as someone lists it. When a seller has corrected the player since, your list keeps the old one until you add the card again. It also keeps the old name when an admin has corrected the card, and there is another one with that name */
cardId: string | null;
/** slab: a graded one, of grader and grade when they are set */
copy: 'any' | 'raw' | 'slab';
/** null = every grader */
grader: 'PSA' | 'BGS' | 'SGC' | 'CGC' | 'TAG' | null;
/** null = every grade */
grade: string | null;
/** null = any price, and also Ask me and what is coming soon */
maxPriceCents: number | null;
currency: 'USD';
/** What fits and is for sale now: GET /wants/matches?wantId={id} */
offered: {
count: number;
lowestPriceCents: number | null;
};
createdAt: string;
};

export type WantedCard = {
/** At least so many different people look for this card in this grade, or for any copy of it: show "10+". It is never exact, only the step that they have reached (10+, 15+, 20+, 30+, 50+ and so on), and a card that fewer than 10 people look for is not in the list. Only people with a confirmed email address and phone, and the people behind one shop count as one, and none who sell this card. Never who, and never what they would pay */
wantedBy: number;
/** The cheapest copy that somebody can buy now, with its photo. Its card and slab are those that people want. A heart follows this copy */
listing: Listing;
/** What this copy costs, so the lowest price in this grade */
lowestCents: number;
/** In this grade, as of the last full hour. null = nobody bids, or it has no slab */
highestBidCents: number | null;
/** Online, in this grade: today and the 29 days before, in UTC. Missing below 10 */
soldIn30Days?: number;
/** How the price has moved, in hundredths of a percent: 840 is +8.4%. It compares the middle of what was paid in these 30 days with the middle of the 30 days before, by the newest sale of each seller. Missing with fewer than 5 sellers in one of the two, and always without a slab */
priceChangeBps?: number;
};
