// Shows the agent's alerts. It stores nothing and answers no page requests.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let a = {};
  try { a = e.data.json(); } catch { /* A push without text still has to show something. */ }
  e.waitUntil(self.registration.showNotification(a.title || 'AurumDesk', { body: a.body || 'Something happened. Open the agent.', tag: a.tag, renotify: !!a.tag, icon: '/icon-192.png', badge: '/icon-192.png', data: { url: a.url || '/' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(async (list) => {
    const open = list.find((c) => 'navigate' in c);
    if (!open) return self.clients.openWindow(url.href);
    await open.focus();
    return open.navigate(url.href);
  }));
});
