const CACHE_PREFIX = "finserpay-client-";
const STATIC_ASSET_REVISION = "dev";
const CACHE_NAME = `${CACHE_PREFIX}v8-${STATIC_ASSET_REVISION}`;
const STATIC_ASSETS = [
  "/icons/finserpay-client-192.png",
  "/icons/finserpay-client-512.png",
  "/icons/finserpay-client-maskable-512.png",
];

async function cacheMissingStaticAssets() {
  const cache = await caches.open(CACHE_NAME);
  const missing = [];

  for (const asset of STATIC_ASSETS) {
    if (!(await cache.match(asset))) missing.push(asset);
  }

  if (missing.length > 0) await cache.addAll(missing);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    cacheMissingStaticAssets().catch(() => undefined)
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME
            )
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;

  if (request.method !== "GET") {
    return;
  }

  const url = new URL(request.url);

  if (url.origin !== self.location.origin) {
    return;
  }

  if (STATIC_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) {
          return cached;
        }

        const response = await fetch(request);

        if (response.ok) {
          await cache.put(request, response.clone());
        }

        return response;
      })
    );
  }
});
