// Everything the app needs is saved on install, so it opens with no internet. New version: new name.
const CACHE='kenos-playlist-d3f2cfd8',FILES=["./", "barlow.woff2", "bonus.jpg", "gothic.woff2", "icon-180.png", "icon-192.png", "icon-512.png", "jersey.woff2", "manifest.webmanifest", "newdanger-cover.jpg", "newdanger-disc.jpg", "storm.jpg", "vol1-cover.jpg", "vol1-disc.jpg", "vol2-cover.jpg", "vol2-disc.jpg", "vol2-sky.jpg"];
addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES.map(f=>new Request(f,{cache:'reload'})))).then(()=>skipWaiting())));
addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(n=>n.startsWith('kenos-playlist-')&&n!==CACHE).map(n=>caches.delete(n)))).then(()=>clients.claim())));
addEventListener('fetch',e=>{
  if(e.request.method!=='GET'||new URL(e.request.url).origin!==location.origin)return;
  e.respondWith(caches.open(CACHE).then(c=>c.match(e.request.mode==='navigate'?'./':e.request,{ignoreSearch:true})).then(r=>r||fetch(e.request)));
});
