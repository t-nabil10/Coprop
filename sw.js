const CACHE='copromanager-v6';
const SHELL=['./','./index.html','./styles.css','./app.js','./manifest.webmanifest','./icons/icon-192.png','./icons/icon-512.png','./icons/apple-touch-icon.png'];

/* Installation tolérante : un fichier manquant (ex. une icône) n'empêche plus la mise à jour du service worker */
self.addEventListener('install',e=>{
 e.waitUntil(caches.open(CACHE).then(c=>Promise.allSettled(SHELL.map(u=>c.add(u)))).then(()=>self.skipWaiting()));
});
self.addEventListener('activate',e=>{
 e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==CACHE).map(x=>caches.delete(x)))).then(()=>self.clients.claim()));
});

self.addEventListener('fetch',e=>{
 const r=e.request;
 if(r.method!=='GET')return;
 const u=new URL(r.url);
 if(u.hostname==='api.github.com')return;           // jamais de cache pour l'API GitHub

 // Fichiers de l'application (même origine) : RÉSEAU D'ABORD => toute nouvelle version d'app.js / index.html est prise tout de suite.
 // Le cache ne sert que hors-ligne.
 if(u.origin===location.origin){
  e.respondWith(
   fetch(r.url,{cache:'no-cache'}).then(res=>{
    if(res&&res.ok){const c=res.clone();caches.open(CACHE).then(ch=>ch.put(r,c));}
    return res;
   }).catch(()=>caches.match(r).then(hit=>hit||(r.mode==='navigate'?caches.match('./index.html'):undefined)))
  );
  return;
 }

 // Bibliothèques CDN (Bootstrap, Chart.js...) : cache d'abord
 e.respondWith(caches.match(r).then(hit=>hit||fetch(r).then(res=>{
  if(res&&(res.ok||res.type==='opaque')){const c=res.clone();caches.open(CACHE).then(ch=>ch.put(r,c));}
  return res;
 })));
});
