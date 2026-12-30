/** The same for both sides, or first for the buyer and then for the seller. */
type Said = string | readonly [buyer: string, seller: string];

/**
 * What the app says about each value of each list of states. They are statements about who has a card and who gets the
 * money, so each is written down here once more: whoever changes what one means has to change it in two places.
 */
export const SENTENCES: Record<string, Record<string, Said>> = {
  // First when the buyer has made the offer, and then when the seller has.
  'Offer.status': {
    open: [
      'Offer sent: $380. They have until 2:47 PM. Nothing is held yet. / The seller asks $380. You have until 2:47 PM.',
      'Jordan offers $380. You have until 2:47 PM. / You asked for $380. Jordan has until 2:47 PM.',
    ],
    accepted: [
      'It is yours until 2:47 PM. Pay $380 at the booth of the seller and show this page.',
      'On hold for Jordan until 2:47 PM. They come to your booth and pay $380.',
    ],
    countered: [
      'They answered with another price. / You answered with another price.',
      'You answered with another price. / They answered with another price.',
    ],
    declined: ['They said no. / You said no.', 'You said no. / They said no.'],
    withdrawn: ['You took it back. / They took it back.', 'They took it back. / You took it back.'],
    expired: 'The time ran out.',
  },
  'Offer.expiredBecause': {
    time: 'The time ran out.',
    other_accepted: [
      'The seller has agreed on something else for this card.',
      'You have agreed on something else for this card.',
    ],
    sold: 'It was sold.',
    price_lowered: [
      'The price is lower now. Look again.',
      'The price was lowered, so this offer ended.',
    ],
    item_changed: [
      'The seller changed the card. Look again.',
      'The card was changed, so this offer ended.',
    ],
    unavailable: 'It is not for sale any more.',
  },
  'Offer.hold.endedBecause': {
    expired: ['The time ran out.', 'Jordan did not come in time.'],
    cancelled_by_buyer: ['You let it go.', 'Jordan let it go.'],
    cancelled_by_seller: ['The seller ended the hold.', 'You ended the hold.'],
    sold: ['You bought it.', 'Sold to Jordan.'],
    sold_to_other: ['It was sold to somebody else.', 'You sold it to somebody else.'],
    payment_failed: ['The payment did not work.', 'The buyer did not pay.'],
  },
  // An offer knows only a part of its sale, so it promises nothing and leads there.
  'Offer.sale.state': {
    reserved: ['Your payment is on its way.', 'The buyer is paying.'],
    sold: ['Paid. The seller sends it.', 'Paid. Look at the sale before you send the card.'],
    shipped: ['On its way. Tell us when it is here.', 'On its way.'],
    delivered: ['Is everything all right?', 'It arrived.'],
    disputed: 'There is a question about this sale. Look at the sale. It can be your turn.',
    completed: ['Complete.', 'Complete. Your money is on its way.'],
    refunded: ['Your money is on its way back.', 'The buyer gets the money back.'],
    cancelled: ['It was cancelled. Nothing was charged.', 'It was cancelled. Nothing was paid.'],
  },
  'SaleDetail.state': {
    reserved: ['Your payment is on its way.', 'The buyer is paying.'],
    sold: ['Paid. The seller sends it by 2:47 PM.', 'Paid. Send it by 2:47 PM.'],
    shipped: [
      'On its way. Tell us when it is here. Without a word it counts as delivered after 2:47 PM.',
      'On its way. Without a word from the buyer it counts as delivered after 2:47 PM.',
    ],
    delivered: [
      'Is everything all right? You can report a problem until 2:47 PM.',
      'It arrived. You are paid after 2:47 PM, when all is well.',
    ],
    disputed: [
      'You reported a problem. The seller has until 2:47 PM to answer.',
      'The buyer says: It is damaged. Answer by 2:47 PM.',
    ],
    completed: ['Complete.', 'Complete. Your money is on its way.'],
    refunded: ['Your money is on its way back.', 'The buyer gets the money back.'],
    cancelled: ['It was cancelled. Nothing was charged.', 'It was cancelled. Nothing was paid.'],
  },
  'SaleDetail.paymentState': {
    none: ['You paid the seller directly.', 'The buyer paid you directly.'],
    processing: ['Your payment is on its way.', 'The buyer is paying.'],
    failed: 'The payment has not worked yet.',
    cancelling: [
      'We are stopping the payment. If it went through, you get all of it back.',
      'We are stopping the payment.',
    ],
    cancelled: ['Nothing was charged.', 'Nothing was paid.'],
    paid: 'Paid. We keep the money until the sale is complete.',
    payout_pending: ['Paid.', 'Your money is on its way.'],
    paid_out: ['Paid.', 'You are paid.'],
    refund_pending: ['Your money is on its way back.', 'The buyer gets the money back.'],
    refunded: ['You got your money back.', 'The buyer got the money back.'],
  },
  'SaleDetail.paymentProblem': {
    declined: 'Your card was refused. Choose another one by 2:47 PM.',
    confirm: 'Your bank wants to ask you. Do it by 2:47 PM.',
  },
  'SaleDetail.endedBecause': {
    payment_failed: 'It was not paid in time.',
    cancelled_by_buyer: ['You cancelled it.', 'The buyer cancelled it.'],
    cancelled_by_seller: ['The seller cancelled it.', 'You cancelled it.'],
    sold_at_booth: 'It was sold at the booth.',
    not_shipped: ['The seller did not send it in time.', 'You did not send it in time.'],
    dispute: 'There was a problem with it.',
    money_went_back: 'The payment was taken back.',
  },
  'SaleDetail.actions': {
    pay: 'Pay $380',
    cancel: ['Cancel the purchase', 'Cancel the sale'],
    ship: 'Add the tracking number',
    correct_tracking: 'Correct the number',
    confirm_received: 'It is here',
    add_photo: 'Add a photo',
    report_problem: 'Report a problem',
    report_not_received: 'It never came',
    refund: 'Give the money back',
    take_back: 'Take the card back',
    contest: 'I do not agree',
    withdraw: 'All is well after all',
    rate: ['Rate the seller', 'Rate the buyer'],
  },
  'Dispute.reason': {
    damaged: 'It is damaged',
    fake: 'It is a fake',
    wrong_item: 'It is another card',
    not_received: 'It never came',
    check: 'We are checking this sale',
  },
  'Dispute.status': {
    seller: [
      'You reported a problem. The seller has until 2:47 PM to answer.',
      'The buyer says: It is damaged. Answer by 2:47 PM.',
    ],
    admin: 'We are looking at it. You do not have to do anything.',
    return: [
      'Send the card back by 2:47 PM. Then you get your money back. Otherwise it can go to the seller.',
      'The buyer sends it back by 2:47 PM.',
    ],
    returning: [
      'On its way back. You get your money back once the seller has it.',
      'On its way back to you. Look at it, and say by 2:47 PM when it is here.',
    ],
    closed: 'We are looking at it. You do not have to do anything.',
  },
  'Dispute.answer': {
    refund: ['The seller gives the money back.', 'You gave the money back.'],
    return: ['The seller wants the card back.', 'You wanted the card back.'],
    contest: ['The seller does not agree.', 'You did not agree.'],
    none: ['The seller did not answer in time.', 'You did not answer in time.'],
  },
  'Dispute.decision': {
    refunded: ['You get your money back.', 'The buyer gets the money back.'],
    rejected: ['The sale stands, and the seller is paid.', 'The sale stands, and you are paid.'],
    withdrawn: [
      'You said that all is well after all.',
      'The buyer said that all is well after all.',
    ],
    not_returned: [
      'You did not send the card back in time, so the seller is paid.',
      'The buyer did not send the card back in time, so you are paid.',
    ],
    money_went_back: 'The payment was taken back.',
  },
  'Shipment.carrier': { usps: 'USPS', ups: 'UPS', fedex: 'FedEx' },
  'Shipment.deliveredBy': {
    receiver: 'It is there.',
    deadline: 'Nobody has said anything, so it counts as delivered.',
  },
  'Bid.status': {
    open: 'Open until 2:47 PM. When a seller says yes, your card is charged at once.',
    accepted: 'A seller said yes.',
    withdrawn: 'You took it back.',
    expired: 'The time ran out.',
  },
  'Bid.endedBecause': {
    by_bidder: 'You took it back.',
    replaced: 'Your newer bid took its place.',
    time: 'The time ran out.',
    card_corrected:
      'The card was written down wrongly and is another one. Look at it and bid again.',
    suspended: 'It ended because your account was locked.',
  },
  'BidForSeller.items.refusal': {
    removed: 'We have taken it down, so you cannot sell it.',
    on_hold: 'Somebody has it on hold.',
    not_sold_online: 'It is not for sale online yet.',
    above_price: 'Its price is lower than this bid. Raise it first.',
  },
  'DisputePhoto.status': {
    waiting: 'This photo has not arrived yet. If it does not come, add it again.',
    processing: 'We are looking at this photo.',
    ready: 'This photo is there.',
    rejected: 'This photo did not work.',
  },
};

/**
 * The same for an offer with inCollection: a card that its owner only shows. There is no table and no price, so the words
 * are others wherever the ones above would not be true (D57).
 */
export const SHOWN_SENTENCES: Record<string, Record<string, Said>> = {
  'Offer.status': {
    open: [
      'Offer sent: $380. They have until 2:47 PM. Nothing is held yet. / Jordan asks $380. You have until 2:47 PM.',
      'Jordan offers $380. You have until 2:47 PM. / You asked for $380. Jordan has until 2:47 PM.',
    ],
    accepted: [
      'It is held for you until 2:47 PM. You agreed on $380. Arrange with Jordan in your messages how you pay and how ' +
        'you get the card. The two of you do this yourselves: the money does not go through the app, and we do not ' +
        'hold it for you.',
      'On hold for Jordan until 2:47 PM. You agreed on $380. Arrange with them in your messages how they pay and how ' +
        'they get the card. The two of you do this yourselves: the money does not go through the app, and we do not ' +
        'hold it for you. When they have the card, say here that it is done.',
    ],
    countered: SENTENCES['Offer.status']?.['countered'] ?? '',
    declined: SENTENCES['Offer.status']?.['declined'] ?? '',
    withdrawn: SENTENCES['Offer.status']?.['withdrawn'] ?? '',
    expired: 'The time ran out.',
  },
  'Offer.expiredBecause': {
    time: 'The time ran out.',
    other_accepted: [
      'The owner has agreed on something else for this card.',
      'You have agreed on something else for this card.',
    ],
    sold: 'It was sold.',
    price_lowered: SENTENCES['Offer.expiredBecause']?.['price_lowered'] ?? '', // never: it has none
    item_changed: [
      'The owner changed the card. Look again.',
      'The card was changed, so this offer ended.',
    ],
    unavailable: 'This card takes no offers in the collection any more.',
  },
  'Offer.hold.endedBecause': {
    expired: [
      'The time ran out, and it is not held any more. If you have paid for it already, write to Jordan.',
      'The time ran out, and it is not held any more.',
    ],
    cancelled_by_buyer: ['You let it go.', 'Jordan let it go.'],
    cancelled_by_seller: ['Jordan ended the hold.', 'You ended the hold.'],
    sold: ['Done. Jordan says that you have the card.', 'Done. Jordan has the card.'],
    sold_to_other: ['It was sold to somebody else.', 'You sold it to somebody else.'],
    payment_failed: ['The payment did not work.', 'The buyer did not pay.'],
  },
};
