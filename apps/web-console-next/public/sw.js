/* eslint-disable no-restricted-globals */
// Up Service Worker (UP5): installable PWA + content-free Web Push wake-up.
// Push payloads are strictly empty: no sender, conversation, or message text
// ever reaches the push service or this worker.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const hasFocusedClient = clients.some((client) => client.focused && client.visibilityState === "visible");
      if (hasFocusedClient) return;

      await self.registration.showNotification("Up", {
        body: "You may have new messages",
        tag: "up-wakeup",
        renotify: true,
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        data: { url: "/" },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    (async () => {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clients) {
        if ("focus" in client) {
          await client.focus();
          return;
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl);
      }
    })(),
  );
});
