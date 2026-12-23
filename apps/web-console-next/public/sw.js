/* eslint-disable no-restricted-globals */
// Up Service Worker (UP5): installable PWA + content-free Web Push wake-up.
// A push for a message is strictly empty: no sender, conversation, or message
// text ever reaches the push service or this worker.
//
// up-calls CL-4: one push has a body, and the body says one thing:
// {"up":"call"}. It is sealed to this browser's own subscription keys, names
// nobody, and lets this worker show "Incoming call" with Accept and Decline
// instead of "You may have new messages". Who is calling is in the encrypted
// offer, which only the page can open.

const ICON = "/icons/icon-192.png";
const CALL_TAG = "up-call";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function isCallPush(event) {
  if (!event.data) return false;
  try {
    const data = event.data.json();
    return Boolean(data) && data.up === "call";
  } catch {
    return false;
  }
}

async function windows() {
  return self.clients.matchAll({ type: "window", includeUncontrolled: true });
}

async function closeCallNotifications() {
  const showing = await self.registration.getNotifications({ tag: CALL_TAG });
  for (const notification of showing) notification.close();
}

self.addEventListener("push", (event) => {
  const call = isCallPush(event);
  event.waitUntil(
    (async () => {
      const clients = await windows();
      const hasFocusedClient = clients.some((client) => client.focused && client.visibilityState === "visible");

      if (call) {
        // An open, visible page rings by itself.
        if (hasFocusedClient) return;
        await self.registration.showNotification("Up", {
          body: "Incoming call",
          tag: CALL_TAG,
          renotify: true,
          requireInteraction: true,
          icon: ICON,
          badge: ICON,
          actions: [
            { action: "accept", title: "Accept" },
            { action: "decline", title: "Decline" },
          ],
          data: { url: "/", call: true },
        });
        return;
      }

      // Whatever follows a call push (the hang-up of a call nobody took, or
      // anything else) means it is no longer ringing: the call notification goes.
      await closeCallNotifications();
      if (hasFocusedClient) return;

      await self.registration.showNotification("Up", {
        body: "You may have new messages",
        tag: "up-wakeup",
        renotify: true,
        icon: ICON,
        badge: ICON,
        data: { url: "/" },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  const data = event.notification.data || {};
  event.notification.close();
  const targetUrl = data.url || "/";
  // For a call: the button pressed, or "accept" nothing — pressing the notification itself just opens Up, which rings.
  const action = data.call && (event.action === "accept" || event.action === "decline") ? event.action : null;
  event.waitUntil(
    (async () => {
      const clients = await windows();
      if (action === "decline") {
        // Only an open page can decline (the answer is an encrypted message). With none, the call rings out.
        for (const client of clients) client.postMessage({ type: "up-call", action: "decline" });
        return;
      }
      for (const client of clients) {
        if ("focus" in client) {
          if (action) client.postMessage({ type: "up-call", action });
          await client.focus();
          return;
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(action ? `${targetUrl}?call=${action}` : targetUrl);
      }
    })(),
  );
});
