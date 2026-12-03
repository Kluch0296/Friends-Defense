import {AsyncLocalStorage} from 'node:async_hooks';
import {REST,DiscordAPIError,HTTPError} from 'discord.js';

// Private seam pinned to discord.js 14.27 / REST 2.6.3. The SDK still resolves
// authentication, multipart bodies, route majors and successful response parsing.
// Its sequential handler's uncancellable sleeps are replaced only on this client.
export function ownDiscordTransport(rest?:REST) {
 const lifetime=new AbortController(),scope=new AsyncLocalStorage<AbortSignal>();
 const requests=new Set<Promise<unknown>>(),operations=new Set<Promise<unknown>>();
 let stopped=false;
 const originalRequest=rest?.request,originalQueue=rest?.queueRequest;
 type Request=Parameters<REST['queueRequest']>[0];
 type Response=Awaited<ReturnType<REST['queueRequest']>>;
 type Lane={busy:boolean;waiters:{grant:()=>void;abort:()=>void;signal:AbortSignal}[]};
 type Bucket={remaining:number;reset:number};
 const lanes=new Map<string,Lane>(),buckets=new Map<string,Bucket>();
 let globalCooldownUntil=0;
 const cancelled=()=>new Error('DISCORD_CANCELLED');
 function mergeBucket(target:Bucket,source:Bucket,now:number){
  const targetExhausted=target.remaining<=0&&target.reset>now,sourceExhausted=source.remaining<=0&&source.reset>now;
  if(targetExhausted||sourceExhausted){target.remaining=0;target.reset=Math.max(targetExhausted?target.reset:0,sourceExhausted?source.reset:0);return;}
  target.remaining=Math.min(target.remaining,source.remaining);target.reset=Math.max(target.reset,source.reset);
 }
 function wait(ms:number,signal:AbortSignal):Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
   const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);};
   const abort=()=>{done();reject(cancelled());};
   const timer=setTimeout(()=>{done();resolve();},Math.max(1,ms));
   signal.addEventListener('abort',abort,{once:true});
  });
 }
 async function acquire(key:string,signal:AbortSignal):Promise<()=>void> {
  signal.throwIfAborted();let lane=lanes.get(key);
  if(!lane){if(lanes.size>=4096)throw new Error('DISCORD_QUEUE_FULL');lane={busy:false,waiters:[]};lanes.set(key,lane);}
  const selected=lane;
  if(selected.busy)await new Promise<void>((resolve,reject)=>{
   const waiter={signal,grant:()=>{signal.removeEventListener('abort',waiter.abort);resolve();},abort:()=>{const index=selected.waiters.indexOf(waiter);if(index>=0)selected.waiters.splice(index,1);reject(cancelled());}};
   selected.waiters.push(waiter);signal.addEventListener('abort',waiter.abort,{once:true});
  });else selected.busy=true;
  let released=false;return ()=>{if(released)return;released=true;const next=selected.waiters.shift();if(next)next.grant();else{selected.busy=false;lanes.delete(key);}};
 }
 if(rest&&originalRequest&&originalQueue){
  // These two internal helpers are read from the installed pinned SDK, not
  // reimplemented: this retains its exact callback exemption and major routing.
  const sdk=rest as unknown as {resolveRequest(options:Request):Promise<{url:string;fetchOptions:Parameters<REST['options']['makeRequest']>[1]}>};
  const routes=REST as unknown as {generateRouteData(route:string,method:string):{bucketRoute:string;majorParameter:string}};
  const inFlightByMajor=new Map<string,Set<Promise<unknown>>>();
  function trackMajor(major:string):()=>void{
   let settle!:()=>void;const pending=new Promise<void>(resolve=>{settle=resolve;});let requests=inFlightByMajor.get(major);if(!requests){requests=new Set();inFlightByMajor.set(major,requests);}requests.add(pending);let active=true;
   return ()=>{if(!active)return;active=false;requests!.delete(pending);if(!requests!.size)inFlightByMajor.delete(major);settle();};
  }
  async function waitForMajor(major:string,signal:AbortSignal):Promise<void>{
   for(;;){signal.throwIfAborted();const pending=[...(inFlightByMajor.get(major)??[])];if(!pending.length)return;
    await new Promise<void>((resolve,reject)=>{const abort=()=>{signal.removeEventListener('abort',abort);reject(cancelled());};signal.addEventListener('abort',abort,{once:true});Promise.allSettled(pending).then(()=>{signal.removeEventListener('abort',abort);resolve();});});
   }
  }
  async function makeRequest(url:string,options:Parameters<REST['options']['makeRequest']>[1],major:string,signal:AbortSignal):Promise<Response>{
   return rest!.options.makeRequest(url,{...options,signal});
  }
  const queue=async(options:Request):Promise<Response>=>{
   const signal=options.signal!;signal.throwIfAborted();
   const route=routes.generateRouteData(options.fullRoute,options.method),callback=route.majorParameter==='burst';
   const routeKey=options.method+':'+route.bucketRoute+':'+route.majorParameter;
   const releaseRoute=callback?()=>{}:await acquire('route:'+routeKey,signal);
    let releaseBucket:()=>void=()=>{},finishMajor:()=>void=()=>{};
   try {
    signal.throwIfAborted();const resolved=await sdk.resolveRequest(options);signal.throwIfAborted();
    const hashKey=options.method+':'+route.bucketRoute;
    let bucketKey=(rest.hashes.get(hashKey)?.value??hashKey)+':'+route.majorParameter;
    if(!callback)releaseBucket=await acquire('bucket:'+bucketKey,signal);
    let bucket=buckets.get(bucketKey);if(!bucket){bucket={remaining:Infinity,reset:0};buckets.set(bucketKey,bucket);}
     for(;;){
      signal.throwIfAborted();if(!callback)await waitForMajor(route.majorParameter,signal);
      if(!callback){
       // Same-major serialization and bucket ownership have completed. A
       // different major may have published a global 429 during that wait.
       const now=Date.now();if(globalCooldownUntil<=now)globalCooldownUntil=0;if(bucket.reset<=now)bucket.remaining=Infinity;
       if(!rest.globalReset||rest.globalReset<=now){rest.globalReset=now+1000;rest.globalRemaining=rest.options.globalRequestsPerSecond;}
       const local=bucket.remaining<=0?bucket.reset-now:0,meter=rest.globalRemaining<=0&&rest.globalReset>now?rest.globalReset-now:0,global=Math.max(globalCooldownUntil-now,meter),delay=Math.max(local,global);
       if(delay>0){await wait(delay,signal);continue;}
       // The final eligibility gate is synchronous with the single debit and
       // makeRequest call; no await or ownership handoff can intervene.
       signal.throwIfAborted();finishMajor=trackMajor(route.majorParameter);rest.globalRemaining--;bucket.remaining--;
      }
      const response=await makeRequest(resolved.url,resolved.fetchOptions,route.majorParameter,signal);signal.throwIfAborted();
      const now=Date.now(),number=(name:string)=>{const raw=response.headers.get(name);if(raw===null)return null;const n=Number(raw);return Number.isFinite(n)&&n>=0?n:null;};
      const offset=typeof rest.options.offset==='function'?rest.options.offset(route.bucketRoute):rest.options.offset;
      const remaining=number('X-RateLimit-Remaining'),reset=number('X-RateLimit-Reset-After'),hash=response.headers.get('X-RateLimit-Bucket');
      const reportedReset=reset===null?null:now+reset*1000+offset;
      if(bucket.remaining<=0&&bucket.reset>now){
       if(remaining===0){bucket.remaining=0;if(reportedReset!==null)bucket.reset=Math.max(bucket.reset,reportedReset);}
      }else{if(remaining!==null)bucket.remaining=remaining;if(reportedReset!==null)bucket.reset=reportedReset;}
      let canonicalKey:string|undefined;
      if(hash){rest.hashes.set(hashKey,{value:hash,lastAccess:now});canonicalKey=hash+':'+route.majorParameter;let canonical=buckets.get(canonicalKey);if(!canonical){canonical=bucket;buckets.set(canonicalKey,canonical);}else if(canonical!==bucket){mergeBucket(canonical,bucket,now);bucket=canonical;}}
      let retryDelay:number|undefined;
      if(response.status===429){
       let retry=number('Retry-After');let body:{retry_after?:unknown;global?:unknown}={};try{body=await response.json() as typeof body;}catch{}
       if(retry===null&&typeof body.retry_after==='number'&&Number.isFinite(body.retry_after)&&body.retry_after>=0)retry=body.retry_after;
       if(retry===null)throw new Error('DISCORD_RATE_LIMITED');
       retryDelay=Math.max(1,retry*1000+offset);
       if(!callback&&(response.headers.has('X-RateLimit-Global')||body.global===true)){globalCooldownUntil=Math.max(globalCooldownUntil,now+retryDelay);}
       else{bucket.remaining=0;bucket.reset=Math.max(bucket.reset,now+retryDelay);}
      }
      // Keep same-major waiters blocked until this response publishes its
      // canonical bucket and global/local debt.
      finishMajor();finishMajor=()=>{};
      if(!callback&&canonicalKey&&canonicalKey!==bucketKey){releaseBucket();releaseBucket=()=>{};bucketKey=canonicalKey;releaseBucket=await acquire('bucket:'+bucketKey,signal);}
      if(retryDelay!==undefined){await wait(retryDelay,signal);continue;}
      if(response.ok)return response;
      if(response.status>=400&&response.status<500){const data=await response.json() as ConstructorParameters<typeof DiscordAPIError>[0];throw new DiscordAPIError(data,(data as {code:number}).code,response.status,options.method,resolved.url,{body:options.body,files:options.files});}
      throw new HTTPError(response.status,response.statusText,options.method,resolved.url,{body:options.body,files:options.files});
     }
    } finally {finishMajor();releaseBucket();releaseRoute();const now=Date.now();for(const [key,bucket] of buckets)if(bucket.reset<=now)buckets.delete(key);}
  };
  rest.queueRequest=queue;
  rest.request=function(options){
   if(stopped)return Promise.reject(new Error('DISCORD_CLOSED'));
   const signal=AbortSignal.any([lifetime.signal,...(scope.getStore()?[scope.getStore()!]:[]),...(options.signal?[options.signal]:[])]);
   if(signal.aborted)return Promise.reject(cancelled());
   // Also bound SDK housekeeping/login requests outside an adapter operation.
   const controller=new AbortController(),timer=scope.getStore()?undefined:setTimeout(()=>controller.abort(),5000);
   const request=originalRequest.call(this,{...options,signal:AbortSignal.any([signal,controller.signal])}).finally(()=>{if(timer)clearTimeout(timer);});
   requests.add(request);void request.then(()=>requests.delete(request),()=>requests.delete(request));return request;
  };
 }
 return {
  run<T>(operation:()=>Promise<T>,timeoutMs:number):Promise<T>{
   if(stopped)return Promise.reject(new Error('DISCORD_CLOSED'));
   const controller=new AbortController(),signal=AbortSignal.any([lifetime.signal,controller.signal]);
   const timer=setTimeout(()=>controller.abort(),Math.max(1,timeoutMs));
   const work=scope.run(signal,async()=>{try{signal.throwIfAborted();const value=await operation();signal.throwIfAborted();return value;}finally{clearTimeout(timer);}});
   operations.add(work);void work.then(()=>operations.delete(work),()=>operations.delete(work));return work;
  },
  stop(){stopped=true;lifetime.abort();},
  async drain(){while(operations.size||requests.size)await Promise.allSettled([...operations,...requests]);},
  release(){if(rest&&originalRequest&&originalQueue){rest.request=originalRequest;rest.queueRequest=originalQueue;}}
 };
}
