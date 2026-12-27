export const source = `
const NAME = 'app-' + RELEASE;
self.addEventListener('install', (event) => event.waitUntil((async () => {
  const cache = await caches.open(NAME);
  await cache.addAll([...FILES, '/']);
})()));
self.addEventListener('activate', (event) => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name !== NAME) await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/v1/')) return;
  if (url.pathname.startsWith('/_next/static/')) event.respondWith(caches.match(url.pathname).then((found) => found ?? fetch(event.request)));
  else if (event.request.mode === 'navigate') event.respondWith(fetch(event.request, { signal: AbortSignal.timeout(3000) }).catch(() => caches.match('/')));
});`;
