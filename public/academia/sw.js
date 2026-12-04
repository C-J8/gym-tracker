/* The cache contains the public app shell and assets. Private API data bypasses it. */
const CACHE = "academia-shell-v1";
const SHELL = "/academia";
const ASSETS = [
  "/academia/manifest.webmanifest",
  "/academia/icon-192.png",
  "/academia/icon-512.png",
];

function staticAsset(url) {
  return (
    url.origin === self.location.origin &&
    ((url.pathname.startsWith("/_next/static/") &&
      /\.(js|css|woff2)$/.test(url.pathname)) ||
      ASSETS.includes(url.pathname))
  );
}

async function storeAssets(urls) {
  const cache = await caches.open(CACHE);
  await Promise.all(
    urls.slice(0, 100).map(async (value) => {
      const url = new URL(value, self.location.origin);
      if (!staticAsset(url)) return;
      try {
        const response = await fetch(url, { credentials: "omit" });
        if (response.ok) await cache.put(url, response);
      } catch {
        /* A later online visit can complete the public asset cache. */
      }
    }),
  );
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - 150))) {
    if (new URL(key.url).pathname !== SHELL) await cache.delete(key);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const response = await fetch(SHELL, {
        credentials: "omit",
        cache: "reload",
      });
      if (!response.ok) throw Error("App shell unavailable");
      const html = await response.clone().text();
      await (await caches.open(CACHE)).put(SHELL, response);
      const urls = [
        ...new Set(
          [...html.matchAll(/(?:src|href)=["']([^"']+)["']/g)].map(
            (match) => match[1],
          ),
        ),
      ];
      await storeAssets([...ASSETS, ...urls]);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith("academia-shell-") && name !== CACHE)
          await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "CACHE_ASSETS" && Array.isArray(event.data.urls))
    event.waitUntil(
      (async () => {
        await storeAssets(event.data.urls);
        const cache = await caches.open(CACHE);
        const urls = event.data.urls
          .map((value) => new URL(value, self.location.origin))
          .filter(staticAsset);
        const present = await Promise.all(urls.map((url) => cache.match(url)));
        event.ports[0]?.postMessage({ ready: present.every(Boolean) });
      })(),
    );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname === "/academia/version.json" ||
    url.pathname.startsWith("/api/")
  )
    return;
  if (request.mode === "navigate" && url.pathname === SHELL) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const response = await fetch(request, { cache: "no-store" });
          if (response.ok) {
            await cache.put(SHELL, response.clone());
            return response;
          }
          return (await cache.match(SHELL)) || response;
        } catch {
          return (await cache.match(SHELL)) || Response.error();
        }
      })(),
    );
  } else if (staticAsset(url)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) await cache.put(request, response.clone());
        return response;
      })(),
    );
  }
});
