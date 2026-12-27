import { vi } from 'vitest';

type Kept = Record<string, string>;
const methods = {
  getItem(this: Kept, key: string) {
    return this[key] ?? null;
  },
  setItem(this: Kept, key: string, value: string) {
    this[key] = value;
  },
  removeItem(this: Kept, key: string) {
    delete this[key];
  },
};

/** What the rules of the app need of a browser. Gives what is kept on the phone, to look at. */
export function pretendBrowser(kept: Kept = {}): Kept {
  const storage = Object.assign(Object.create(methods) as Kept, kept); // Object.create() has no type
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('dispatchEvent', () => true);
  return storage;
}
