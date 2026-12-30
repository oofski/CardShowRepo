/**
 * What this function needs of a service worker. TypeScript has no types for one next to those of a page.
 * https://w3c.github.io/ServiceWorker/
 */
interface Work {
  waitUntil: (work: Promise<unknown>) => void;
}
interface Client {
  visibilityState: 'visible' | 'hidden';
  focus: () => Promise<unknown>;
  postMessage: (message: 'news' | { open: string }) => void;
}
interface Events {
  install: Work;
  activate: Work;
  message: Work & { data: unknown; ports: readonly MessagePort[] };
  fetch: Work & {
    request: Request;
    respondWith: (answer: Response | Promise<Response>) => void;
  };
  push: Work & { data: { json: () => unknown } | null };
  notificationclick: Work & { notification: Notification };
}
interface Scope {
  location: Location;
  registration: ServiceWorkerRegistration;
  clients: {
    claim: () => Promise<void>;
    matchAll: (options: { type: 'window'; includeUncontrolled: true }) => Promise<Client[]>;
    openWindow: (path: string) => Promise<unknown>;
  };
  skipWaiting: () => Promise<void>;
  addEventListener: <K extends keyof Events>(kind: K, listener: (event: Events[K]) => void) => void;
}

/** Differs for each version. With SERVICE_WORKER=off all lists are empty. */
export interface Values {
  version: string;
  /** Everything that the app needs to start, by its path. */
  files: string[];
  /** Large, and only for people with a shop. Kept once somebody has loaded it. */
  later: string[];
  /** The first parts of the addresses that belong to the app. */
  screens: string[];
}

/**
 * Opens the app without a server, and shows news while it is closed.
 *
 * Runs on the phone: version.ts sends the text of this function, so it can use nothing from outside. What the API says
 * never passes here. start.tsx has the other half. Pages may send 'keep the rest' and 'take this page', and get 'news' and
 * { open: path }.
 * One that sends its version with a port gets 'this', 'another' or 'off': which version the phone opens next.
 *
 * A new version takes over in the background as soon as all of it is here. A page that is open goes on with the files of
 * its own version, and loads the new page when it suits the person. The other way round nobody can rely on: Chromium
 * sometimes lets a version that was called wait for half a minute.
 *
 * So up to three versions run at the same time: one that is open, one that takes over, and one that arrives already. Each
 * has a cache of its own. Only install() removes unfinished ones, because no two versions install at the same time.
 */
export function serviceWorker(scope: Scope, { version, files, later, screens }: Values): void {
  const ours = `app-${version}`;
  const SHELL = '/shell';
  /** Stands in the cache of a version that another one has replaced. */
  const REPLACED = '/replaced';
  const isOff = files.length === 0;

  /**
   * The worker that reads codes finds its files behind the # of its address. A kept answer has an address of its own,
   * without that part. One without an address takes that of the request.
   */
  const withoutAddress = ({ body, status, headers }: Response) =>
    new Response(body, { status, headers });

  // Has the name of a file, and that has a hash. So one from the version before is the same, and so is one that an
  // install has left behind when the connection broke.
  async function keep(cache: Cache, path: string, mayLoad: boolean): Promise<void> {
    const known = await caches.match(path);
    if (known !== undefined) await cache.put(path, known);
    else if (mayLoad) await cache.add(path);
  }

  const findOthers = async () =>
    (await caches.keys()).filter((name) => name.startsWith('app-') && name !== ours);

  /** All or nothing: when this fails, the browser goes on with the version before. */
  async function install(): Promise<void> {
    const cache = await caches.open(ours);
    await cache.delete(REPLACED); // on the way back to a former version
    await Promise.all(files.map((path) => keep(cache, path, true)));
    await Promise.all(later.map((path) => keep(cache, path, false)));
    const page = await fetch(SHELL, { cache: 'no-store' });
    // While a new version starts, another server can still answer with the page of the old one. Its files are not here.
    if (!page.ok || !(await page.clone().text()).includes(version)) {
      throw new Error('The page does not belong to these files');
    }
    await cache.put(SHELL, page);
    for (const cacheName of await findOthers()) {
      // Could not be installed. Until now its files were of use for this version.
      if ((await caches.match(SHELL, { cacheName })) === undefined) await caches.delete(cacheName);
    }
    if (!(await caches.has(ours))) throw new Error('These files have been deleted');
  }

  /** Not when this version takes over: the next one can arrive by then, and Safari does not always say when it is. */
  async function empty(): Promise<void> {
    await Promise.all((await findOthers()).map((name) => caches.delete(name)));
  }

  /** The version before keeps its files, because it can still be open. The one before that does not. */
  async function replace(cacheName: string): Promise<void> {
    if ((await caches.match(REPLACED, { cacheName })) !== undefined) await caches.delete(cacheName);
    else await (await caches.open(cacheName)).put(REPLACED, new Response());
  }

  async function takeOver(): Promise<void> {
    if (!isOff) {
      // The version before may have taken over only a moment ago, when this one was on the phone already.
      await (await caches.open(ours)).delete(REPLACED);
      for (const cacheName of await findOthers()) await replace(cacheName);
    }
    await scope.clients.claim();
  }

  async function answerWith(path: string, event: Events['fetch']): Promise<Response> {
    // The name of a file is enough, whichever version it is of.
    const found = await caches.match(path, path === SHELL ? { cacheName: ours } : {});
    if (found !== undefined) return withoutAddress(found);
    const answer = await fetch(event.request);
    if (answer.ok && later.includes(path)) {
      const copy = answer.clone();
      // A phone without room still gets the file.
      event.waitUntil(
        caches
          .open(ours)
          .then((cache) => cache.put(path, copy))
          .catch(() => {}),
      );
    }
    return answer;
  }

  scope.addEventListener('install', (event) => {
    // Switched off: from now on everything comes from the server.
    event.waitUntil((isOff ? empty() : install()).then(() => scope.skipWaiting()));
  });
  scope.addEventListener('activate', (event) => event.waitUntil(takeOver()));

  scope.addEventListener('message', (event) => {
    const other = isOff ? 'off' : 'another';
    event.ports[0]?.postMessage(event.data === version ? 'this' : other);
    if (event.data === 'take this page') event.waitUntil(scope.clients.claim());
    if (event.data === 'keep the rest' && later.length > 0) {
      event.waitUntil(
        caches
          .open(ours)
          .then((cache) => Promise.all(later.map((path) => keep(cache, path, true))))
          .catch(() => {}), // the next start asks again
      );
    }
  });

  scope.addEventListener('fetch', (event) => {
    const { request } = event;
    const { origin, pathname, search } = new URL(request.url);
    if (isOff || request.method !== 'GET' || origin !== scope.location.origin) return;
    if (pathname.startsWith('/_next/static/')) {
      event.respondWith(answerWith(pathname, event));
      return;
    }
    const parts = pathname.split('/').filter((part) => part !== '');
    if (request.mode !== 'navigate' || !screens.includes(parts[0] ?? '')) return;
    // The web server sends /cards/ on to /cards.
    const path = `/${parts.join('/')}`;
    event.respondWith(
      path === pathname ? answerWith(SHELL, event) : Response.redirect(path + search),
    );
  });

  /** Only ever an address of ours, whoever has sent the message. */
  function pathOf(address: unknown): string {
    const { origin, pathname, search } = new URL(String(address), scope.location.origin);
    return origin === scope.location.origin ? pathname + search : '/news';
  }

  async function showNews(data: { json: () => unknown } | null): Promise<void> {
    // Always shows something. Safari takes the permission away from an app that gets a message and stays silent.
    let title = 'You have news';
    let path = '/news';
    try {
      const message = data?.json() as { notification: { title: string; navigate: string } };
      title = String(message.notification.title);
      path = pathOf(message.notification.navigate);
    } catch {
      // Not a message of ours.
    }
    const pages = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const isSeen = pages.some((page) => page.visibilityState === 'visible');
    // Takes the place of the last one, and rings again. The types do not know renotify yet.
    const options: NotificationOptions & { renotify: boolean } = {
      tag: 'news',
      renotify: true,
      icon: '/icons/icon-192.png',
      data: path,
      silent: isSeen,
    };
    await scope.registration.showNotification(title, options);
    for (const page of pages) page.postMessage('news');
  }
  scope.addEventListener('push', (event) => event.waitUntil(showNews(event.data)));

  async function openNews(path: string): Promise<void> {
    const [page] = await scope.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (page === undefined) {
      // It is about the person themselves, and the app can still be in the test world (../world.ts).
      await scope.clients.openWindow(`${path}#own`);
      return;
    }
    page.postMessage({ open: path });
    await page.focus();
  }
  scope.addEventListener('notificationclick', (event) => {
    event.notification.close();
    event.waitUntil(openNews(pathOf(event.notification.data)));
  });
}
