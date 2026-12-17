/* The cache contains the public app shell and assets. Private API data bypasses it. */
const CACHE = "academia-shell-v1";
const SHELL = "/academia";
const ASSETS = [
  "/academia/manifest.webmanifest",
  "/academia/icon-192.png",
  "/academia/icon-512.png",
];

function restState(action) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("academia-rest-notices", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("state");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const database = open.result;
      const transaction = database.transaction("state", "readwrite");
      const store = transaction.objectStore("state");
      const read = store.get("current");
      let result;
      read.onsuccess = () => {
        result = action(read.result || {}, (value) =>
          store.put(value, "current"),
        );
      };
      transaction.oncomplete = () => {
        database.close();
        resolve(result);
      };
      transaction.onerror = () => {
        database.close();
        reject(transaction.error);
      };
    };
  });
}

self.addEventListener("message", (event) => {
  if (
    event.data?.type !== "REST_ALERT_STATE" ||
    !Number.isSafeInteger(event.data.generation)
  )
    return;
  event.waitUntil(
    restState((current, save) => {
      if (!current.generation || event.data.generation > current.generation)
        save({
          id: event.data.id,
          generation: event.data.generation,
          seen: null,
        });
    })
      .then(() => event.ports[0]?.postMessage(true))
      .catch(() => event.ports[0]?.postMessage(false)),
  );
});

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let payload;
      try {
        payload = event.data.json();
      } catch {
        return;
      }
      if (
        typeof payload.id !== "string" ||
        !Number.isSafeInteger(payload.generation) ||
        !Number.isFinite(payload.deadline) ||
        Date.now() > payload.deadline + 120000 ||
        payload.deadline > Date.now() + 5000
      )
        return;
      let show = true;
      try {
        show = await restState((current, save) => {
          if (
            current.generation > payload.generation ||
            current.seen === payload.id
          )
            return false;
          save({
            id: payload.id,
            generation: payload.generation,
            seen: payload.id,
          });
          return true;
        });
      } catch {
        /* Browser storage restrictions do not suppress a valid push. */
      }
      if (!show) return;
      await self.registration.showNotification("Descanso concluído", {
        body: "Você já pode começar a próxima série.",
        icon: "/academia/icon-192.png",
        badge: "/academia/icon-192.png",
        tag: `gym-rest:${payload.id}`,
        vibrate: [200, 100, 200],
        data: { url: "/academia?t=session" },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  if (!event.notification.tag.startsWith("gym-rest:")) return;
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const existing = windows.find((client) => {
        const url = new URL(client.url);
        return (
          url.origin === self.location.origin && url.pathname === "/academia"
        );
      });
      if (existing) await existing.focus();
      else await self.clients.openWindow("/academia?t=session");
    })(),
  );
});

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
