// Newest page when online, last copy when offline. The big AI files are downloaded once.
const CACHE = 'vocal-studio-v1';
const SHELL = ['./', 'engine.js', 'isolate.js', 'mp3.js', 'lame.min.js', 'manifest.webmanifest', 'icons/icon-192.png',
  'ai/voice.wasm', 'ai/enc.onnx', 'ai/erb_dec.onnx', 'ai/df_dec.onnx', 'ai/config.txt'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(k => Promise.all(k.filter(n => n.startsWith('vocal-studio-') && n !== CACHE).map(n => caches.delete(n))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const fresh = () => fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {})); }
    return r;
  });
  const saved = () => caches.open(CACHE).then(c => c.match(e.request));
  e.respondWith(u.pathname.includes('/ai/')
    ? saved().then(hit => hit || fresh())
    : fresh().catch(() => saved().then(hit => hit || Response.error())));
});
