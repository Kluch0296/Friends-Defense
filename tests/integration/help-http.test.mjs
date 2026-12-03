// «Как играть» over HTTP (run23): GET/HEAD /api/help, the /help page and its script and styles, all under the same CSP.
// Needs a built dist/public (npm run build), like the other startHttp tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {moduleAt,root} from '../helpers.mjs';
const {startHttp}=await moduleAt('src/adapters/http.ts');
const {buildHelpReference}=await moduleAt('src/application/help-reference.ts');
const {loadGameConfig}=await moduleAt('src/domain/config.ts');
const config=loadGameConfig(JSON.parse(readFileSync('config/game.json','utf8')));
const CSP="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const publicRoot=join(root,'dist','public');

async function start(extras){
 const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));
 const origin='http://127.0.0.1:'+port,engine={publicSnapshot:()=>({sessionEpoch:'epoch',seq:1})};
 const http=await startHttp(engine,{port,host:'127.0.0.1',publicOrigin:origin},publicRoot,{maxSpectators:5},undefined,extras);
 return {origin,http};
}

test('GET and HEAD /api/help serve the reference JSON with the site headers; /help, /help.js and /help.css are explicit assets',async()=>{
 const reference=buildHelpReference(config),{origin,http}=await start({helpJson:JSON.stringify(reference)});
 try{
  const api=await fetch(origin+'/api/help');
  assert.equal(api.status,200);
  assert.equal(api.headers.get('content-type'),'application/json; charset=utf-8');
  assert.equal(api.headers.get('content-security-policy'),CSP);
  assert.equal(api.headers.get('x-content-type-options'),'nosniff');
  assert.equal(api.headers.get('cache-control'),'no-store');
  assert.deepEqual(await api.json(),reference);
  const head=await fetch(origin+'/api/help',{method:'HEAD'});
  assert.equal(head.status,200);assert.equal(await head.text(),'');
  assert.equal(Number(head.headers.get('content-length')),Buffer.byteLength(JSON.stringify(reference)));
  const post=await fetch(origin+'/api/help',{method:'POST',body:'{}'});
  assert.equal(post.status,405);assert.equal(post.headers.get('allow'),'GET, HEAD');
  for(const [path,type,file] of [['/help','text/html; charset=utf-8','help.html'],['/help.html','text/html; charset=utf-8','help.html'],['/help.js','text/javascript; charset=utf-8','help.js'],['/help.css','text/css; charset=utf-8','help.css']]){
   const response=await fetch(origin+path);
   assert.equal(response.status,200,path);
   assert.equal(response.headers.get('content-type'),type,path);
   assert.equal(response.headers.get('content-security-policy'),CSP,path);
   assert.equal(await response.text(),readFileSync(join(publicRoot,file),'utf8'),path);
   const headOnly=await fetch(origin+path,{method:'HEAD'});
   assert.equal(headOnly.status,200,path);assert.equal(await headOnly.text(),'');
  }
  const manifest=JSON.parse(readFileSync(join(publicRoot,'art','asset-manifest.json'),'utf8'));
  for(const path of ['/art/help-weapons.webp','/art/help-enemies.webp',manifest.extraSprites['tower-trap'].url]){
   const url=new URL(path,origin),art=await fetch(url);
   assert.equal(art.status,200,path);
   assert.equal(art.headers.get('content-type'),'image/webp');
   assert.deepEqual(Buffer.from(await art.arrayBuffer()),readFileSync(join(publicRoot,url.pathname.slice(1))));
   const artHead=await fetch(url,{method:'HEAD'});
   assert.equal(artHead.status,200);
   assert.equal(await artHead.text(),'');
  }
  // The observer and the admin routes are unchanged.
  assert.equal((await fetch(origin+'/')).headers.get('content-type'),'text/html; charset=utf-8');
  assert.equal((await fetch(origin+'/help/extra')).status,404);
 }finally{await http.close();}
});

test('without help data /api/help is 404 while the page still loads and shows its own error note',async()=>{
 const {origin,http}=await start();
 try{
  const api=await fetch(origin+'/api/help');
  assert.equal(api.status,404);assert.deepEqual(await api.json(),{ok:false,code:'NOT_FOUND'});
  assert.equal((await fetch(origin+'/help')).status,200);
 }finally{await http.close();}
});

test('help page fits the CSP and the size budget: no inline script or style, no data: or external URLs, help.js ≤ 18 KB',()=>{
 const html=readFileSync('public/help.html','utf8'),css=readFileSync('web/help.css','utf8');
 for(const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/giu)){assert.match(match[1],/\bsrc="\/help\.js"/u);assert.equal(match[2].trim(),'');}
 assert.doesNotMatch(html,/<style\b/iu);
 assert.doesNotMatch(html,/\sstyle\s*=/iu);
 assert.doesNotMatch(html,/\son[a-z]+\s*=/iu,'no inline event handlers');
 assert.doesNotMatch(html+css,/data:/iu);
 assert.doesNotMatch(html+css,/https?:\/\//iu);
 assert.doesNotMatch(css,/@import|url\(/iu);
 assert.match(html,/<link rel="stylesheet" href="\/help\.css">/u);
 assert.match(html,/href="\/"/u,'a link back to the observer');
 assert.ok(statSync(join(publicRoot,'help.js')).size<=18*1024,'help.js '+statSync(join(publicRoot,'help.js')).size);
});
