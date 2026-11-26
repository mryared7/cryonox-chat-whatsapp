/* Service worker del panel del WhatsApp IA de Cryonox: recibe los avisos push y abre la solicitud al tocarlos. */
"use strict";

self.addEventListener("install", function () {
  self.skipWaiting();
});
self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", function (event) {
  var d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch (e) {
    d = { body: event.data ? event.data.text() : "" };
  }
  var titulo = d.title || "Nuevo prospecto del WhatsApp";
  var avisoVentanas = self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (cs) {
    cs.forEach(function (c) {
      c.postMessage({ tipo: "nueva-solicitud", folio: d.tag || "" });
    });
  });
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(titulo, {
        body: d.body || "",
        tag: d.tag || undefined,
        renotify: !!d.tag,
        icon: "/icons/panel-192.png",
        badge: "/icons/badge-96.png",
        data: { url: d.url || "/panel" },
      }),
      avisoVentanas,
    ]),
  );
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || "/panel";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (cs) {
      for (var i = 0; i < cs.length; i++) {
        var c = cs[i];
        if (new URL(c.url).pathname.indexOf("/panel") === 0 && "focus" in c) {
          c.postMessage({ tipo: "abrir", url: url });
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
