// NOT-01, NOT-05: shows a push message while the back office is closed, and opens it when clicked. What it
// says comes from the server and holds no amounts or names.

// NFR-16: the mark as the icon, and the one-colour gauge as the badge Android shows in the status bar.
const ICON = '/brand/dipledger-mark-512.png';
const BADGE = '/brand/dipledger-badge-mono.png';

self.addEventListener('push', (event) => {
  const { notificationId, title, body } = event.data.json();
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag: notificationId,
      icon: ICON,
      badge: BADGE,
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openInbox());
});

async function openInbox() {
  const [page] = await self.clients.matchAll({ type: 'window' });
  if (!page) return self.clients.openWindow('/notifications');
  await page.focus();
  return page.navigate('/notifications');
}
