// ADHD planner 2027 service worker: cache the app shell so it works
// fully offline, but always try the network first for the shell so a
// new deploy (e.g. demo counting fixes) reaches visitors promptly
// instead of an old cached app.js running on.
const CACHE = "payclear-v35";
const ASSETS = [
  ".",
  "index.html",
  "styles.css",
  "app.js",
  "calc.js",
  "manifest.webmanifest",
  "icons/icon.svg",
  "icons/icon-192.png",
  "icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      // cache:"reload" bypasses the HTTP cache so the new shell is fresh.
      .then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.pathname.startsWith("/api/")) return; // auth + short-link backend: always live, never cached
  if (url.origin !== self.location.origin) return;
  // Network-first for everything same-origin: fresh code when online,
  // cached shell when offline.
  event.respondWith(
    fetch(event.request, { cache: "no-cache" }).then((response) => {
      if (response.ok) {
        const copy = response.clone();
        caches.open(CACHE).then((cache) => cache.put(event.request, copy));
      }
      return response;
    }).catch(async () =>
      (await caches.match(event.request, { ignoreSearch: true })) ||
      caches.match("index.html"))
  );
});
