import { CacheableResponsePlugin } from "workbox-cacheable-response";
import { ExpirationPlugin } from "workbox-expiration";
import { matchPrecache, precacheAndRoute } from "workbox-precaching";
import { registerRoute, setCatchHandler } from "workbox-routing";
import { CacheFirst } from "workbox-strategies";
import { dbPromise } from "./js/db.js";
import { notificationOpenPath } from "./js/notification-url.js";
import { syncQueuedPosts } from "./js/sync-posts.js";

// Injected by vite-plugin-pwa at build time ([] in dev)
precacheAndRoute(self.__WB_MANIFEST);

// ─── Caching strategies ───────────────────────────────────────────────────────

// Google Fonts — cache first, 1-year TTL
registerRoute(
  ({ url }) =>
    url.origin === "https://fonts.googleapis.com" || url.origin === "https://fonts.gstatic.com",
  new CacheFirst({
    cacheName: "google-fonts",
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 10, maxAgeSeconds: 365 * 24 * 60 * 60 }),
    ],
  }),
);

// The page writes the posts store after a response parses (see feed.ts). This
// worker does not: a cache update here used to clear the store before the body
// was known to be valid, and any throw became Response.error(), which the page
// treats as an outage.

// Offline fallbacks
setCatchHandler(async ({ event }) => {
  if (event.request.destination === "document") {
    return (await matchPrecache("/fallback.html")) ?? Response.error();
  }
  if (event.request.destination === "image") {
    return (await matchPrecache("/src/images/failwhale.jpg")) ?? Response.error();
  }
  return Response.error();
});

// ─── Background Sync ─────────────────────────────────────────────────────────

async function syncNewPosts() {
  const db = await dbPromise;
  await syncQueuedPosts(db);
  // Notify all open clients to refresh the feed
  const allClients = await clients.matchAll();
  for (const client of allClients) {
    const chan = new MessageChannel();
    client.postMessage("refresh", [chan.port2]);
  }
}

self.addEventListener("sync", (event) => {
  if (event.tag === "sync-new-posts") {
    event.waitUntil(syncNewPosts());
  }
});

// ─── Push notifications ───────────────────────────────────────────────────────

self.addEventListener("push", (event) => {
  const payload = event.data ? JSON.parse(event.data.text()) : {};
  const { title = "New!", content = "Something new happened!", openUrl = "/" } = payload;
  event.waitUntil(
    self.registration.showNotification(title, {
      body: content,
      icon: "/src/images/icons/app-icon-96x96.png",
      badge: "/src/images/icons/app-icon-96x96.png",
      data: { openUrl },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  const notification = event.notification;
  const target = notificationOpenPath(notification.data?.openUrl, self.location.origin);
  notification.close();
  event.waitUntil(
    clients.matchAll().then((clientsArr) => {
      const client = clientsArr.find((c) => c.visibilityState === "visible");
      if (client) {
        return client.navigate(target).then((navigated) => (navigated ?? client).focus());
      }
      return clients.openWindow(target);
    }),
  );
});

// ─── Lifecycle ────────────────────────────────────────────────────────────────

// Allow the page to trigger skipWaiting when a new SW is available.
self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
  // Legacy ACK for feed.js message handler
  if (event.ports?.[0]) event.ports[0].postMessage("ACK");
});
