/* Cache Storage belongs to the entire origin, so never remove sibling apps’ caches. */
const CACHE_PREFIX='mortelbook-',CACHE=CACHE_PREFIX+'v28';
const SHELL=['./','index.html','config.js','js/safe.js','js/shim.js','manifest.webmanifest','icons/icon-192.png','icons/icon-512.png'];
const shellUrls=new Set(SHELL.map(p=>new URL(p,self.registration.scope).href));
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith(CACHE_PREFIX)&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=='GET'||u.origin!==location.origin||!u.href.startsWith(self.registration.scope))return;
  const isNavigation=e.request.mode==='navigate';
  if(!isNavigation&&!shellUrls.has(u.href))return;
  e.respondWith(fetch(e.request).then(r=>{
    if(r.ok){const cp=r.clone();e.waitUntil(caches.open(CACHE).then(c=>c.put(e.request,cp)))}
    return r;
  }).catch(async()=>{
    const c=await caches.open(CACHE),r=await c.match(e.request);
    if(r)return r;
    if(isNavigation){const page=await c.match('index.html');if(page)return page}
    return new Response('Hors connexion',{status:503,headers:{'Content-Type':'text/plain'}});
  }));
});
