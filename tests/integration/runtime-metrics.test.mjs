import test from 'node:test';import assert from 'node:assert/strict';import {moduleAt} from '../helpers.mjs';
const {createRuntimeMetrics,countingStore,formatMetricsLine}=await moduleAt('src/application/runtime-metrics.ts');
const sample={rssBytes:1000,maxRssBytes:2000,heapUsedBytes:300,eventLoopP99Ms:null,eventLoopMaxMs:null,spectators:0,connections:0};
test('pump percentiles, maximum and buckets ignore non-finite and negative durations',()=>{
 const metrics=createRuntimeMetrics(0);for(const value of [0.5,1,3,25,150,NaN,-1])metrics.recordPump(value);
 const window=metrics.window(sample,1000);assert.equal(window.pumps,5);assert.equal(window.pumpP50Ms,3);assert.equal(window.pumpP95Ms,150);assert.equal(window.pumpMaxMs,150);assert.deepEqual(window.pumpBuckets,[2,0,1,0,0,0,1,0,0,1]);
});
test('a second window starts empty and measures the wall interval',()=>{
 const metrics=createRuntimeMetrics(0);metrics.recordPump(3);metrics.recordCommit();metrics.window(sample,1000);const window=metrics.window(sample,1500);
 assert.equal(window.pumps,0);assert.equal(window.pumpP50Ms,null);assert.equal(window.pumpP95Ms,null);assert.equal(window.pumpMaxMs,null);assert.equal(window.commits,0);assert.deepEqual(window.pumpBuckets,[0,0,0,0,0,0,0,0,0,0]);assert.equal(window.windowMs,500);
});
test('bounded ring keeps the last capacity samples for percentiles while counters cover all pumps',()=>{
 const metrics=createRuntimeMetrics(0,4);for(const value of [100,100,1,1,1,1])metrics.recordPump(value);const window=metrics.window(sample,1000);
 assert.equal(window.pumps,6);assert.equal(window.pumpBuckets.reduce((sum,count)=>sum+count,0),6);assert.equal(window.pumpP95Ms,1);assert.equal(window.pumpMaxMs,100);
});
// 8.3a: a commit is accepted in memory; the metric counts successful saves (writes to disk).
test('countingStore delegates all nine methods and counts only successful saves',async()=>{
 const calls=[];const result={revision:7};const store={
  load:(...args)=>{calls.push(['load',args]);return {checkpoint:null,identities:[]};},
  lookupIdentity:(...args)=>{calls.push(['lookupIdentity',args]);return null;},
  findReceipt:(...args)=>{calls.push(['findReceipt',args]);return null;},
  commit:(...args)=>{calls.push(['commit',args]);return result;},
  save:(...args)=>{calls.push(['save',args]);return {revision:7,bytes:10};},
  saved:(...args)=>{calls.push(['saved',args]);return null;},
  custody:(...args)=>{calls.push(['custody',args]);return [];},
  backup:async(...args)=>{calls.push(['backup',args]);return {destination:'d',schemaVersion:4,revision:7,integrity:'ok',createdWallMs:1};},
  close:(...args)=>{calls.push(['close',args]);}
 };
 let counted=0;const wrapped=countingStore(store,()=>counted++);
 const batch={expectedRevision:6};assert.deepEqual(wrapped.load(),{checkpoint:null,identities:[]});assert.equal(wrapped.lookupIdentity('discord','u'),null);assert.equal(wrapped.findReceipt('c'),null);assert.equal(wrapped.commit(batch),result);assert.equal(counted,0,'a commit is not a write');assert.deepEqual(wrapped.save('stage'),{revision:7,bytes:10});assert.equal(wrapped.saved(),null);assert.deepEqual(wrapped.custody('item',5),[]);assert.deepEqual(await wrapped.backup('dest'),{destination:'d',schemaVersion:4,revision:7,integrity:'ok',createdWallMs:1});wrapped.close();
 assert.equal(counted,1);assert.deepEqual(calls.map(([name])=>name),['load','lookupIdentity','findReceipt','commit','save','saved','custody','backup','close']);
 assert.deepEqual(calls.find(([name])=>name==='commit'),['commit',[batch]]);assert.deepEqual(calls.find(([name])=>name==='save'),['save',['stage']]);assert.deepEqual(calls.find(([name])=>name==='custody'),['custody',['item',5]]);
 const failing=countingStore({...store,save:()=>{throw new Error('SAVE_FAILED');}},()=>counted++);const before=counted;assert.throws(()=>failing.save('stage'),/SAVE_FAILED/);assert.equal(counted,before);
});
test('formatMetricsLine emits the prefix and the fifteen D2 keys in order',()=>{
 const window=createRuntimeMetrics(0).window(sample,60000);const line=formatMetricsLine(window);
 assert.equal(line.startsWith('Метрики: '),true);const parsed=JSON.parse(line.slice('Метрики: '.length));
 assert.deepEqual(Object.keys(parsed),['format','windowMs','pumps','pumpP50Ms','pumpP95Ms','pumpMaxMs','pumpBuckets','eventLoopP99Ms','eventLoopMaxMs','rssBytes','maxRssBytes','heapUsedBytes','commits','spectators','connections']);
 assert.equal(parsed.format,1);
});
