const SHELL = 'shiori-shell-v1';
const ROOT = new URL('./', self.location.href);
const ASSETS = ['./','index.html','style.css','app.js','model.js','data.js','reader.js','icon.svg','icon-192.png','icon-512.png','app.webmanifest'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(SHELL).then(cache => cache.addAll(ASSETS.map(path => new URL(path,ROOT)))));
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('shiori-shell-') && key !== SHELL) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || !url.href.startsWith(ROOT.href)) return;
  const path = url.pathname.slice(ROOT.pathname.length);
  if (event.request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL);
      const key = new URL(event.request.mode === 'navigate' ? './' : path,ROOT);
      try {
        const response = await fetch(event.request);
        if (response.ok) {
          await cache.put(key,response.clone()).catch(() => {});
          return response;
        }
        return (await cache.match(key)) || response;
      } catch {
        return (await cache.match(key)) || Response.error();
      }
    })());
  } else if (ASSETS.includes(path)) {
    event.respondWith(caches.open(SHELL).then(async cache => (await cache.match(event.request)) || fetch(event.request)));
  }
});
