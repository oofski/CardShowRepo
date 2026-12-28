/** A list of cards, as text that the API can read. */
export interface List {
  text: string;
  /** The file does not say how its letters are written, so names with accents can be wrong. */
  isGuessed: boolean;
}

export type FileProblem = 'excel_file' | 'not_text' | 'too_many_rows' | 'unreadable';

/** No phone can hold every file. The API takes less than half of it, and some files have two bytes for each letter. */
const MOST_BYTES = 5_000_000;

const startsWith = (bytes: Uint8Array, ...prefix: number[]) =>
  prefix.every((byte, index) => bytes[index] === byte);

/**
 * Reads a file that somebody has chosen. Excel saves "CSV UTF-8", "Unicode Text" as UTF-16, and plain "CSV" with the
 * letters of Windows. The app sends text, so it has to know which one it is.
 */
export async function readList(file: Blob): Promise<List | { problem: FileProblem }> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.slice(0, MOST_BYTES).arrayBuffer());
  } catch {
    return { problem: 'unreadable' }; // it was deleted, or it is still in a cloud
  }
  // .xlsx and .xls
  if (startsWith(bytes, 0x50, 0x4b, 0x03, 0x04) || startsWith(bytes, 0xd0, 0xcf, 0x11, 0xe0)) {
    return { problem: 'excel_file' };
  }
  const isWide = startsWith(bytes, 0xff, 0xfe) || startsWith(bytes, 0xfe, 0xff);
  let list: List;
  try {
    const letters = isWide ? (bytes[0] === 0xff ? 'utf-16le' : 'utf-16be') : 'utf-8';
    list = { text: new TextDecoder(letters, { fatal: true }).decode(bytes), isGuessed: false };
  } catch {
    list = { text: new TextDecoder('windows-1252').decode(bytes), isGuessed: true };
  }
  if (list.text.includes('\0')) return { problem: 'not_text' }; // a photo, for example
  return file.size > MOST_BYTES ? { problem: 'too_many_rows' } : list;
}

const SEPARATORS = /[\t,;|"\r\n]+/;

/** A few names with letters that can be wrong. Whoever knows the players sees it at once. */
export function namesWithAccents(text: string): string[] {
  const cells = text.split(SEPARATORS).filter((cell) => /[^ -~]/.test(cell));
  return [...new Set(cells.map((cell) => cell.trim()))].slice(0, 3);
}

/** Whether the list has the column Ships. Only then somebody has to know what it does. */
export function hasShips(text: string): boolean {
  const top = text.slice(0, 10_000).split('\n', 10); // some programs write a title above the names of the columns
  return top.some((line) =>
    line.split(SEPARATORS).some((cell) => cell.trim().toLowerCase() === 'ships'),
  );
}
