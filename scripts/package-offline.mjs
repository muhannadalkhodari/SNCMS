import {build} from 'esbuild';import {cp,mkdir,readFile,readdir,writeFile,rm} from 'node:fs/promises';import {createHash} from 'node:crypto';import {join} from 'node:path';
const out='dist/offline';await rm(out,{recursive:true,force:true});await mkdir(out,{recursive:true});await cp('dist/web',join(out,'web'),{recursive:true});
await build({entryPoints:['src/local/offline.ts'],outfile:join(out,'server.mjs'),bundle:true,format:'esm',platform:'node',target:'node24',packages:'bundle'});
await build({entryPoints:['src/local/restore-cli.ts'],outfile:join(out,'restore.mjs'),bundle:true,format:'esm',platform:'node',target:'node24'});
const names=['index.html','sw.js',...(await readdir(join(out,'web','assets'))).sort().map(name=>'assets/'+name)],files={};for(const name of names)files[name]=createHash('sha256').update(await readFile(join(out,'web',name))).digest('hex');
await writeFile(join(out,'manifest.json'),JSON.stringify({version:'0.1.0',files},null,2)+'\n');await cp('docs/offline-local.md',join(out,'README.md'));console.log('Offline package: '+names.length+' assets; no npm install at venue (requires Node 24 and trusted TLS).');
