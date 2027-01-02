import { defineConfig } from 'vite';
import {readdirSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
export default defineConfig({
  server: { host: '127.0.0.1', proxy: { '/api': 'http://127.0.0.1:8787' } },
  build: { outDir: 'dist/web', emptyOutDir: true },
  plugins:[{name:'sncms-static-only-offline',closeBundle(){
    const paths=['/','/index.html',...readdirSync('dist/web/assets').sort().map(n=>'/assets/'+n)],version=createHash('sha256').update(JSON.stringify(paths)).digest('hex').slice(0,20);
    writeFileSync('dist/web/sw.js',`const CACHE='sncms-static-${version}',ASSETS=${JSON.stringify(paths)};
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('sncms-static-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(u.origin!==self.location.origin||e.request.method!=='GET'||u.pathname.startsWith('/api/'))return;if(e.request.mode==='navigate'&&['/','/admin','/judge','/desk','/field','/results','/arena','/display/arena','/display/schedule','/display/results','/offline','/paper','/volunteers','/skills','/certificates'].includes(u.pathname)){e.respondWith(fetch(e.request).catch(()=>caches.match('/index.html')));return;}if(ASSETS.includes(u.pathname))e.respondWith(caches.match(u.pathname).then(r=>r||fetch(e.request)));});
`);
  }}]
});
