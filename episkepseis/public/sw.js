// Κρατά την εφαρμογή διαθέσιμη χωρίς σήμα. Τα δεδομένα τα φυλάει το Firestore, όχι αυτό το αρχείο.
// Άλλαξε τον αριθμό έκδοσης σε κάθε νέα δημοσίευση.
const V = 'episkepseis-v1';
const SHELL = ['./', './index.html', './app.js', './config.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(V).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/__/')) return;
  // Πρώτα δίκτυο (για να έρχονται οι αναβαθμίσεις), αλλιώς ό,τι είναι αποθηκευμένο.
  e.respondWith((async () => {
    const c = await caches.open(V);
    try {
      const net = await fetch(e.request);
      if (net.ok) c.put(e.request, net.clone());
      return net;
    } catch {
      return (await c.match(e.request, { ignoreSearch: true })) || (await c.match('./index.html')) || Response.error();
    }
  })());
});
