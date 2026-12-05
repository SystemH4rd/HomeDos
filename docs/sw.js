/* Offline shell only: no API responses, tokens, boards or attachments enter this cache. */
'use strict';
const CACHE='homedos-shell-v1';
const ASSETS=["./", "styles.css?v=5", "auth.css?v=6", "file-viewer.css?v=1", "shared-board.css?v=2", "pdf-export.css?v=4", "responsive.css?v=4", "comfort.css?v=1", "next-version.css?v=1", "usability.css?v=3", "app.js?v=13", "auth-config.js?v=4", "sync.js?v=5", "file-viewer.js?v=1", "shared-board.js?v=4", "editor-drafts.js?v=1", "device-session.js?v=2", "auth.js?v=8", "pdf-export.js?v=4", "resilience.js?v=1", "vendor/supabase.js"];

self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(ASSETS)).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('homedos-shell-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
 const req=event.request,url=new URL(req.url),base=new URL(self.registration.scope);
 if(req.method!=='GET'||url.origin!==base.origin||!url.pathname.startsWith(base.pathname)||url.pathname.includes('/downloads/'))return;
 const navigation=req.mode==='navigate',staticFile=/\.(?:js|mjs|css)$/.test(url.pathname);
 if(!navigation&&!staticFile)return;
 event.respondWith((async()=>{const cache=await caches.open(CACHE);
  if(!navigation){const hit=await cache.match(req);if(hit)return hit;}
  const cacheKey=navigation?new URL(url.pathname,base).href:req;
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),4500);
  try{const response=await fetch(req,{signal:controller.signal});if(response.ok){event.waitUntil(cache.put(cacheKey,response.clone()).catch(()=>{}));return response;}if(response.status<500)return response;}catch{}finally{clearTimeout(timeout);}
  const fallback=await cache.match(req)||navigation&&await cache.match(new URL('./',base).href);
  return fallback||new Response('HomeDos: цей файл ще не збережено для роботи без мережі. Відкрийте сайт із підключенням один раз.',{status:503,headers:{'Content-Type':'text/plain;charset=utf-8'}});
 })());
});
