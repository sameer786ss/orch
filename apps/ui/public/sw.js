self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  if (!event.data) return;
  let payload;
  try {
    payload = event.data.json();
  } catch {
    return;
  }

  if (payload.type === "interaction_resolved" && payload.tag) {
    event.waitUntil(
      self.registration.getNotifications({ tag: payload.tag }).then((list) => {
        for (const n of list) n.close();
      }),
    );
    return;
  }

  const title = payload.title || "Orch";
  const options = {
    body: payload.body || "",
    icon: payload.icon || "/icon.png",
    badge: payload.badge || "/badge.png",
    tag: payload.tag || undefined,
    renotify: true,
    requireInteraction: payload.type === "interaction_required",
    data: payload,
    actions: Array.isArray(payload.actions) ? payload.actions : [],
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  const data = event.notification.data || {};
  event.notification.close();

  const apiBase = "https://api.orch.live";
  const action = event.action;

  if (action && data.interactionId && data.actionToken) {
    let body = null;
    if (action === "allow_once" || action === "deny") {
      body = { decision: action, actionToken: data.actionToken };
    } else if (action.startsWith("option_") && Array.isArray(data.options)) {
      const idx = Number.parseInt(action.slice("option_".length), 10);
      const chosen = data.options[idx];
      if (typeof chosen === "string") {
        body = { answer: chosen, actionToken: data.actionToken };
      }
    }

    if (body) {
      event.waitUntil(
        fetch(`${apiBase}/v1/interactions/${encodeURIComponent(data.interactionId)}/respond`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }).catch(() => undefined),
      );
      return;
    }
  }

  const targetUrl = data.threadId ? `/?thread=${encodeURIComponent(data.threadId)}` : "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ("focus" in client) {
          client.postMessage({ type: "orch:open-thread", threadId: data.threadId || null });
          return client.focus();
        }
      }
      return self.clients.openWindow(targetUrl);
    }),
  );
});
