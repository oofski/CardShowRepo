/** 1 card, 5,000 cards */
export const cardsText = (count: number): string =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'card' : 'cards'}`;
