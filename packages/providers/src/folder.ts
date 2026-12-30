import type { PhotoStorage } from './storage.ts';

/**
 * The same storage, and everything in it is in one folder. Whoever has this cannot name a file outside of it, and reads
 * the names without the folder. The test world keeps its photos like this (D73).
 */
export function inFolder(storage: PhotoStorage, folder: string): PhotoStorage {
  const inside = (key: string) => `${folder}/${key}`;
  const outside = (key: string) => key.slice(folder.length + 1);
  return {
    // The bucket is the same for both.
    prepare: () => storage.prepare(),
    findProblems: () => storage.findProblems(),
    createUploadLink: (key) => storage.createUploadLink(inside(key)),
    download: (key) => storage.download(inside(key)),
    upload: (key, file, contentType) => storage.upload(inside(key), file, contentType),
    remove: (keys) => storage.remove(keys.map(inside)),
    async createViewLinks(keys, seconds) {
      const links = await storage.createViewLinks(keys.map(inside), seconds);
      return new Map(Array.from(links, ([key, link]) => [outside(key), link]));
    },
    async list(path, limit) {
      const files = await storage.list(inside(path), limit);
      return files.map((file) => ({ ...file, key: outside(file.key) }));
    },
  };
}
