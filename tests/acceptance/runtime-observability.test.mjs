import test from 'node:test';import assert from 'node:assert/strict';import {once} from 'node:events';import {WebSocket} from 'ws';import {fixture,environment,waitFor,secret} from '../helpers.mjs';import {port,launch,halt,send,ready} from './production-harness.mjs';
const metricKeys=['format','windowMs','pumps','pumpP50Ms','pumpP95Ms','pumpMaxMs','pumpBuckets','eventLoopP99Ms','eventLoopMaxMs','rssBytes','maxRssBytes','heapUsedBytes','commits','spectators','connections'];
const metricPrefix='Метрики: ';
const metricLines=log=>log.split('\n').filter(line=>line.includes(metricPrefix)).map(line=>JSON.parse(line.slice(line.indexOf(metricPrefix)+metricPrefix.length).trim()));
test('disabled Discord is explicit degraded readiness and the process keeps running',{timeout:200000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p),url='http://127.0.0.1:'+p;const instance=launch(file,false);
 try{
  assert.deepEqual(await ready(instance,url),{ok:true,ready:true,discord:'disabled'});
  assert.match(instance.log(),/Discord выключен/);
  const line=await waitFor(()=>metricLines(instance.log())[0],75000);
  assert.deepEqual(Object.keys(line),metricKeys);assert.equal(line.format,1);assert.ok(line.pumps>0);assert.ok(line.rssBytes>0);assert.ok(line.maxRssBytes>0);assert.equal(line.spectators,0);
  const log=instance.log();for(const text of [secret,'inherited-private-discord-sentinel','inherited-private-admin-sentinel',dir])assert.equal(log.includes(text),false);
  assert.deepEqual(await ready(instance,url),{ok:true,ready:true,discord:'disabled'});assert.equal(instance.child.exitCode,null);
 }finally{await halt(instance);}
});
test('metrics count spectators, connections and commits',{timeout:200000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p),url='http://127.0.0.1:'+p;const instance=launch(file,true);const sockets=[];
 try{
  await ready(instance,url);
  for(let index=0;index<3;index++){const ws=new WebSocket(url.replace('http:','ws:')+'/api/stream',{origin:url});sockets.push(ws);await once(ws,'message');}
  const joined=await send(dir,{receipt:'metrics_join',command:'!старт'});assert.equal(joined.ok,true);
  const lines=await waitFor(()=>{const all=metricLines(instance.log());return all.some(line=>line.spectators===3&&line.connections>=3)?all:null;},130000);
  assert.ok(lines.reduce((sum,line)=>sum+line.commits,0)>=1);
 }finally{for(const ws of sockets)ws.terminate();await halt(instance);}
});
