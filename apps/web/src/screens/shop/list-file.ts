/** A list of cards, as text that the API can read. */
export interface List {
  text: string;
  /** The file does not say how its letters are written, so names with accents can be wrong. */
  isGuessed: boolean;
}

const startsWith = (bytes: Uint8Array, ...prefix: number[]) =>
  prefix.every((byte, index) => bytes[index] === byte);

/**
 * Reads a file that somebody has chosen. Excel saves "CSV UTF-8", "Unicode Text" as UTF-16, and plain "CSV" with the
 * letters of Windows. The app sends text, so it has to know which one it is.
 */
export async function readList(file: Blob): Promise<List | { problem: 'excel_file' | 'not_text' }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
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
  return list.text.includes('\0') ? { problem: 'not_text' } : list; // a photo, for example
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
