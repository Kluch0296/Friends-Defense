import type {StorePort} from './store-port.js';
export const PUMP_BUCKET_BOUNDS_MS=[1,2,5,10,15,20,30,50,100] as const; // index 9 = >100
export interface MetricsSample {rssBytes:number;maxRssBytes:number;heapUsedBytes:number;eventLoopP99Ms:number|null;eventLoopMaxMs:number|null;spectators:number;connections:number}
export interface MetricsWindow {format:1;windowMs:number;pumps:number;pumpP50Ms:number|null;pumpP95Ms:number|null;pumpMaxMs:number|null;pumpBuckets:number[];eventLoopP99Ms:number|null;eventLoopMaxMs:number|null;rssBytes:number;maxRssBytes:number;heapUsedBytes:number;commits:number;spectators:number;connections:number}
export interface RuntimeMetrics {recordPump(ms:number):void;recordCommit():void;window(sample:MetricsSample,wallNow:number):MetricsWindow}
const round=(value:number)=>Math.round(value*100)/100;
const roundOrNull=(value:number|null)=>value===null?null:round(value);
export function createRuntimeMetrics(startWallMs:number,capacity=4096):RuntimeMetrics {
 const ring=new Float64Array(capacity);let head=0,filled=0,start=startWallMs,pumps=0,commits=0,max=0,buckets=new Array<number>(PUMP_BUCKET_BOUNDS_MS.length+1).fill(0);
 return {
  recordPump(ms){
   if(!Number.isFinite(ms)||ms<0)return;
   pumps++;const found=PUMP_BUCKET_BOUNDS_MS.findIndex(bound=>ms<=bound);const bucket=found<0?PUMP_BUCKET_BOUNDS_MS.length:found;buckets[bucket]=(buckets[bucket]??0)+1;max=Math.max(max,ms);
   ring[head]=ms;head=(head+1)%capacity;if(filled<capacity)filled++;
  },
  recordCommit(){commits++;},
  window(sample,wallNow){
   const sorted=Float64Array.from(ring.subarray(0,filled)).sort();const count=sorted.length;
   const percentile=(p:number)=>{const value=count===0?undefined:sorted[Math.ceil(p*count)-1];return value===undefined?null:round(value);};
   const result:MetricsWindow={format:1,windowMs:wallNow-start,pumps,pumpP50Ms:percentile(0.5),pumpP95Ms:percentile(0.95),pumpMaxMs:count===0?null:round(max),pumpBuckets:buckets,eventLoopP99Ms:roundOrNull(sample.eventLoopP99Ms),eventLoopMaxMs:roundOrNull(sample.eventLoopMaxMs),rssBytes:sample.rssBytes,maxRssBytes:sample.maxRssBytes,heapUsedBytes:sample.heapUsedBytes,commits,spectators:sample.spectators,connections:sample.connections};
   head=0;filled=0;start=wallNow;pumps=0;commits=0;max=0;buckets=new Array<number>(PUMP_BUCKET_BOUNDS_MS.length+1).fill(0);
   return result;
  }
 };
}
export function countingStore(store:StorePort,onCommit:()=>void):StorePort {
 return {
  load:(...args)=>store.load(...args),
  lookupIdentity:(...args)=>store.lookupIdentity(...args),
  findReceipt:(...args)=>store.findReceipt(...args),
  // A commit is accepted in memory (8.3a D2); a successful save is one write to disk (the metric commits), also the 'window' save
  // the store makes inside commit.
  commit:(...args)=>{const result=store.commit(...args);if(result.saved)onCommit();return result;},
  save:(...args)=>{const result=store.save(...args);onCommit();return result;},
  saved:(...args)=>store.saved(...args),
  revertToSaved:()=>store.revertToSaved(),
  custody:(...args)=>store.custody(...args),
  backup:(...args)=>store.backup(...args),
  close:(...args)=>store.close(...args)
 };
}
export function formatMetricsLine(window:MetricsWindow):string {return 'Метрики: '+JSON.stringify(window);}
