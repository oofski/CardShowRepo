/**
 * The numbers of scan and photos. All limits come from drawn slabs, so look at them again with real ones (Q25 in
 * docs/DECISIONS.md). They only choose what the app says: every photo can be taken.
 */

/** Of a photo that goes out. The server keeps a file of up to MOST_BYTES as it is, and writes a larger one again. */
export const LONG_SIDE = 2_400;
export const QUALITIES = [0.88, 0.8, 0.7, 0.6];
export const MOST_BYTES = 1_200_000;

/** So often a number without the link of a grader has to be read. */
export const SAME_TIMES = 3;
/** A slab counts again when it was away for so long. */
export const GONE_MS = 1_000;
/** A picture without the slab counts for so long at most: the reader rests now and then, and a slow phone reads seldom. */
export const PICTURE_MS = 250;
/** The two sizes in which the pictures of the camera are read by turns. Each of them finds codes that the other misses. */
export const READ_WIDTHS = [1_080, 1_620];
/** Lines of a barcode that have to agree. With fewer than 8 some numbers of boxes were wrong, and slabs need fewer. */
export const LINES = { slab: 2, box: 8 };
/** Then the page says how to go on without the camera. */
export const NO_LUCK_MS = 8_000;

/** Somebody who has taken a photo does not wait longer for the reader of codes, which can be on its way for minutes. */
export const READER_MS = 4_000;
/** Nor for an answer at all. A slow phone looks at a photo for some seconds. */
export const ANSWER_MS = 15_000;

/** How often the camera looks how the slab lies. */
export const HINT_EVERY_MS = 500;
/** The long side of the picture for that. */
export const LOOK_SIDE = 1_600;
/** The share of the label that is burnt out to white. */
export const GLARE = 0.03;
/** Of the print on the label. Less is a hand that moves, or a lens that has not found its distance. */
export const SHARP = 0.12;

/** Less room than that, and the phone may not keep the photos. */
export const LITTLE_ROOM = 50_000_000;

/** A slab that takes so much of the width of a photo is as large as it can be. */
export const FULL = 0.7;
