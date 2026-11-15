/* voxid service worker — push notifications only (no offline cache, so deploys are never stale). */

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }

  const isCall = data.type === "call";
  const from = typeof data.from === "string" ? data.from : "kisi";

  const title = isCall ? "Incoming call" : `@${from}`;
  const body = isCall ? `@${from} tumhe call kar raha hai` : "Naya encrypted message";

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag: isCall ? "voxid-call" : `voxid-msg-${from}`,
      renotify: true,
      requireInteraction: isCall,
      silent: false,
      icon: "/icon.svg",
      badge: "/icon.svg",
      vibrate: isCall ? [200, 120, 200, 120, 200] : [80],
      data,
      actions: isCall ? [{ action: "open", title: "Open" }] : [],
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = data.type === "call" ? "/?incoming=1" : "/";

  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = all.find((c) => c.url.startsWith(self.location.origin));
      if (existing) {
        try {
          await existing.focus();
          existing.postMessage({ type: "voxid:push", data });
        } catch {
          /* ignore */
        }
        return;
      }
      await self.clients.openWindow(url);
    })(),
  );
});
