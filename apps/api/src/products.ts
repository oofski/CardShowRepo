import type { Transaction, items } from '@app/db';
import { cleanCertNumber, cleanGrade, cleanSerial, type Grader } from '@app/domain';

import {
  type Author,
  boxProblems,
  type CardInput,
  type CleanCard,
  cleanCard,
  type CleanSealedProduct,
  cleanSealedProduct,
  compareBoxes,
  correctCard,
  correctSealedProduct,
  findBox,
  findCard,
  findOrCreateCards,
  findOrCreateSealedProducts,
  playerProblems,
  type SealedProductInput,
} from './catalog.ts';
import { HttpError, type Problem } from './errors.ts';

type ItemRow = typeof items.$inferSelect;

/** What an item is. Exactly one of the first four, or a slab whose card is not known yet. */
export interface ProductInput {
  cardId?: string | undefined;
  card?: CardInput | undefined;
  sealedProductId?: string | undefined;
  sealedProduct?: SealedProductInput | undefined;
  slab?: SlabInput | null | undefined;
  serial?: string | null | undefined;
}
export interface SlabInput {
  grader: Grader;
  certNumber?: string | undefined;
  grade?: string | undefined;
}
export const PRODUCT_FIELDS = ['cardId', 'card', 'sealedProductId', 'sealedProduct'] as const;

/** What a request says about an item, in the form in which we store it. */
export interface CleanProduct {
  cardId?: string | undefined;
  card?: CleanCard | undefined;
  sealedProductId?: string | undefined;
  sealedProduct?: CleanSealedProduct | undefined;
  /** What belongs to this one copy. */
  copy: Pick<ItemRow, 'serial' | 'grader' | 'certNumber' | 'grade'>;
}

/** Adds what is wrong to problems. The result is only usable when nothing was added. */
export function cleanProduct(input: ProductInput, problems: Problem[]): CleanProduct {
  const { cardId, card, sealedProductId, sealedProduct, slab } = input;
  const given = PRODUCT_FIELDS.filter((field) => input[field] !== undefined);
  const isSealed = sealedProduct !== undefined || sealedProductId !== undefined;
  const hasSlab = slab !== undefined && slab !== null;
  const hasSerial = input.serial !== undefined && input.serial !== null;
  if (given.length > 1) problems.push({ path: `/${given[1]}`, issue: 'more_than_one_product' });
  else if (isSealed && hasSlab) problems.push({ path: '/slab', issue: 'only_for_cards' });
  else if (isSealed && hasSerial) problems.push({ path: '/serial', issue: 'only_for_cards' });
  // A scanned slab can wait for its card. Anything else needs to be something.
  else if (given.length === 0 && slab?.certNumber === undefined) {
    problems.push({ path: '/card', issue: 'required' });
  }

  const serial = hasSerial ? cleanSerial(input.serial ?? '') : null;
  if (serial === undefined) problems.push({ path: '/serial', issue: 'not_a_serial' });
  const certNumber =
    hasSlab && slab.certNumber !== undefined ? cleanCertNumber(slab.grader, slab.certNumber) : null;
  if (certNumber === undefined) problems.push({ path: '/slab/certNumber', issue: 'not_a_cert' });
  const grade = hasSlab && slab.grade !== undefined ? cleanGrade(slab.grader, slab.grade) : null;
  if (grade === undefined) problems.push({ path: '/slab/grade', issue: 'not_a_grade' });
  return {
    cardId,
    card: card === undefined ? undefined : cleanCard(card, '/card', problems),
    sealedProductId,
    sealedProduct:
      sealedProduct === undefined
        ? undefined
        : cleanSealedProduct(sealedProduct, '/sealedProduct', problems),
    copy: {
      serial: serial ?? null,
      grader: hasSlab ? slab.grader : null,
      certNumber: certNumber ?? null,
      grade: grade ?? null,
    },
  };
}

type ProductIds = Pick<ItemRow, 'cardId' | 'sealedProductId'>;

/**
 * Finds the card or the box in the catalog, or adds it. When it is the one that the item has already, the
 * seller is correcting a text that they typed in.
 */
export async function resolveProduct(
  tx: Transaction,
  { card, sealedProductId, sealedProduct, ...ids }: CleanProduct,
  author: Author,
  present?: ProductIds,
): Promise<ProductIds> {
  const { sellerId } = author;
  let { cardId } = ids;
  if (cardId !== undefined && cardId !== present?.cardId) {
    const found = await findCard(tx, sellerId, cardId);
    if (found === undefined) refuse([{ path: '/cardId', issue: 'not_found' }]);
    cardId = found?.id; // another one, when an admin has joined the two
  }
  if (sealedProductId !== undefined && sealedProductId !== present?.sealedProductId) {
    const found = await findBox(tx, sellerId, sealedProductId);
    if (found === undefined) refuse([{ path: '/sealedProductId', issue: 'not_found' }]);
  }
  if (card !== undefined) {
    if (present?.cardId && (await correctCard(tx, author, present.cardId, card))) return present;
    const found = (await findOrCreateCards(tx, [card], author)).get(card.identityKey);
    if (found === undefined) throw new Error('The card was not saved');
    refuse(playerProblems(card, found));
    return { cardId: found.id, sealedProductId: null };
  }
  if (sealedProduct !== undefined) {
    const old = present?.sealedProductId;
    if (old && (await correctSealedProduct(tx, author, old, sealedProduct))) return present;
    const [found] = await findOrCreateSealedProducts(tx, [sealedProduct], author);
    if (found === undefined) throw new Error('The sealed product was not saved');
    if (compareBoxes(sealedProduct, found) !== 'same') refuse(boxProblems(found));
    return { cardId: null, sealedProductId: found.id };
  }
  return { cardId: cardId ?? null, sealedProductId: sealedProductId ?? null };
}

/** Another player or box under the same number is a question for the person, not a mistake in the request. */
const QUESTIONS = new Set(['other_player', 'other_product']);

export function refuse(problems: Problem[]): void {
  if (problems.length === 0) return;
  if (problems.some((problem) => QUESTIONS.has(problem.issue))) {
    throw new HttpError(
      409,
      'catalog_conflict',
      'The catalog has something else under this number. Use the id in details, or add a variation',
      problems,
    );
  }
  throw new HttpError(400, 'invalid_request', 'The request body is not valid', problems);
}
