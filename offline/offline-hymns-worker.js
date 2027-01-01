const scope = new URL(self.registration.scope);
const shellName = 'catholic-hymn-offline-shell-v1';
const scoresName = 'catholic-hymn-offline-scores-v1';
const page = new URL('offline-hymns.html', scope).href;
const shell = [page, ...['offline-hymns.js','offline-hymns.webmanifest','offline-hymns-icon.svg']
  .map(file => new URL(file, scope).href)];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(shellName).then(cache => cache.addAll(shell)));
});
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== scope.origin) return;
  const path = url.origin + url.pathname;
  if (shell.includes(path)) {
    event.respondWith((async () => {
      const cache = await caches.open(shellName);
      try {
        const response = await fetch(request);
        if (response.ok) await cache.put(path, response.clone());
        return response;
      } catch (error) {
        const saved = await cache.match(path);
        if (saved) return saved;
        throw error;
      }
    })());
  } else if (['image',''].includes(request.destination) &&
      /\/(?:hymns\/hymns|responsorial-psalm\/(?:common|year-[abc])|거룩한 성가집\/hymns)\/[^/]+\.(?:webp|png|jpe?g|svg)$/i.test(decodeURIComponent(url.pathname))) {
    event.respondWith((async () => {
      if (url.searchParams.has('offline-revision')) return fetch(request);
      return (await caches.open(scoresName)).match(path).then(saved => saved || fetch(request));
    })());
  }
});
