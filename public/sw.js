// Keeps the whole app on the device, so it opens at once and also without internet (music still needs YouTube).
// The version and the list are written by `node tools/stamp.mjs`: run it after any change in public/.
const VERSION = "78bd2b2e2e19";
const FILES = ["./", "fonts/manrope.woff2", "fonts/unbounded.woff2", "icon-192.png", "icon.svg", "js/app.js", "js/config.js", "js/core.js", "js/play.js", "js/player.js", "js/pool.js", "js/songs.js", "js/stats.js", "js/store.js", "js/sync.js", "js/ui.js", "manifest.webmanifest", "songs.min.json", "style.css"];
const CACHE = "vmm-" + VERSION;

// A new version is downloaded completely before it replaces the old one, so files of two versions never mix.
self.addEventListener("install", (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "no-cache" })))));
});

self.addEventListener("activate", (e) => e.waitUntil((async () => {
  const old = (await caches.keys()).filter((k) => k !== CACHE);
  await Promise.all(old.map((k) => caches.delete(k)));
  await self.clients.claim();
  // Pages of the first app version can't reload themselves when a new version arrives.
  if (old.some((k) => k.startsWith("gm-shell"))) for (const page of await self.clients.matchAll({ type: "window" })) page.navigate(page.url).catch(() => {});
})()));

self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then((c) => c.match(request.mode === "navigate" ? "./" : request, { ignoreSearch: true })).then((r) => r || fetch(request)));
});
