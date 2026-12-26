// Keeps the map itself on this device, so that it opens without a connection. The data has its own
// store (see weather.ts). vite.config.ts adds `version` and `files` for each build.
/* global version, files */
const patience = 4000;

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(version).then((cache) =>
      // Names under /assets/ change with their content. Ask the server about the others.
      cache.addAll(
        files.map((file) =>
          file.startsWith("/assets/") ? file : new Request(file, { cache: "no-cache" }),
        ),
      ),
    ),
  );
});

self.addEventListener("activate", (event) => {
  const clean = async () => {
    for (const name of await caches.keys()) if (name !== version) await caches.delete(name);
    await self.clients.claim();
  };
  event.waitUntil(clean());
});

async function serve(request, path) {
  const cache = await caches.open(version);
  const saved = await cache.match(path, { ignoreVary: true });
  if (!saved) return fetch(request);
  if (request.mode !== "navigate") return saved;
  // Always prefer the current page, so that nobody is stuck on an old release.
  const fresh = fetch(request).then((response) => (response.ok ? response : saved));
  const late = new Promise((resolve) => setTimeout(resolve, patience, saved));
  return Promise.race([fresh.catch(() => saved), late]);
}

self.addEventListener("fetch", (event) => {
  const { origin, pathname } = new URL(event.request.url);
  if (event.request.method === "GET" && origin === self.location.origin && files.includes(pathname))
    event.respondWith(serve(event.request, pathname));
});
