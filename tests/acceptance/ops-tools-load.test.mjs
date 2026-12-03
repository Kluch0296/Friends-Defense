import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,root} from '../helpers.mjs';

const load=args=>spawnSync(process.execPath,[join(root,'dist','tools','load.mjs'),...args],{cwd:root,encoding:'utf8',windowsHide:true,timeout:280000});

test('smoke load run writes a receipt with measured figures and no fixture paths',{timeout:300000},()=>{
 const dir=fixture();
 const work=join(dir,'w');
 const result=load(['--profile=smoke','--work='+work,'--host-label=local-test']);
 assert.equal(result.status,0,result.stderr);
 const text=readFileSync(join(work,'load-receipt.json'),'utf8');
 const receipt=JSON.parse(text);
 assert.deepEqual(Object.keys(receipt),['format','tool','profile','hostLabel','startedAtUtc','endedAtUtc','plannedMs','elapsedMs','completed','interrupted','host','release','config','server','ack','stateAge','spectators','enemies','players','harness','targets','verdict','soak','limitations']);
 assert.equal(receipt.profile,'smoke');
 assert.equal(receipt.completed,true);
 assert.equal(receipt.players.joined,2);
 assert.equal(receipt.spectators.connected,3);
 assert.equal(receipt.spectators.refusedExtra,null);
 assert.ok(receipt.ack.count>0);
 assert.ok(receipt.stateAge.frames>0);
 assert.ok(receipt.server.windows>=1);
 assert.deepEqual(Object.keys(receipt.enemies),['min','max','mean','atLeast96PctFraction','cycles','pausedMs','hullRefreshes','outcomes','holdErrors','adminCommits']);
 assert.ok(receipt.enemies.max>=20);
 assert.ok(receipt.enemies.cycles>=1);
 assert.equal(receipt.enemies.holdErrors,0);
 assert.ok(Number.isInteger(receipt.server.qualifyingWindows)&&receipt.server.qualifyingWindows>=0);
 assert.ok(['pass','fail','not-measured'].includes(receipt.verdict.substep));
 assert.ok(receipt.server.commits>=1);
 assert.ok(receipt.server.revisionEnd>=1);
 assert.equal(Object.keys(receipt.verdict).length,4);
 assert.equal(receipt.soak,null);
 assert.equal(receipt.config.spectatorStream,'light');
 assert.ok(receipt.spectators.bytesPerSecondPerSpectator.primary>0);
 assert.ok(receipt.spectators.bytesPerSecondPerSpectator.othersMean<receipt.spectators.bytesPerSecondPerSpectator.primary);
 assert.equal(text.includes(dir),false);
 assert.equal(text.includes('ADMIN_TOKEN='),false);
 assert.ok(receipt.limitations.includes('latency percentiles use 1 ms histogram buckets'));
});

test('load checks its output paths before any server starts',{timeout:60000},()=>{
 const dir=fixture();
 const taken=join(dir,'taken.json');
 writeFileSync(taken,'{}\n');
 const exists=load(['--profile=smoke','--work='+join(dir,'w1'),'--out='+taken]);
 assert.equal(exists.status,1);
 assert.match(exists.stderr,/OUT_EXISTS/);
 const missing=load(['--profile=smoke','--work='+join(dir,'w2'),'--out='+join(dir,'no-such-dir','r.json')]);
 assert.equal(missing.status,1);
 assert.match(missing.stderr,/OUT_DIR_MISSING/);
});

test('load refuses out-of-range options and install paths before starting anything',{timeout:60000},()=>{
 const dir=fixture();
 const usage=load(['--profile=load','--players=11','--work='+join(dir,'w')]);
 assert.equal(usage.status,1);
 assert.match(usage.stderr,/USAGE/);
 const forbidden=load(['--profile=smoke','--work='+join(dir,'var','lib','friends-defense','w')]);
 assert.equal(forbidden.status,1);
 assert.match(forbidden.stderr,/WORK_PATH_FORBIDDEN/);
});

// H-2: an admin pause the tool did not take back (an operation that timed out but was applied later, as after an online backup)
// must not stay until the end of the run. The test pauses the world itself through the synthetic admin token and waits for the
// tool to resume it and confirm the resume by /api/snapshot. The run has no enemies: without wave cycles and hull holds the tool
// takes no admin pause of its own, so only the leftover-pause check can resume the world (no race with an own cycle or hold).
test('load resumes a world left on an admin pause and counts the resumes',{timeout:300000},async()=>{
 const {spawn}=await import('node:child_process');const {createServer}=await import('node:net');const {existsSync}=await import('node:fs');const {pathToFileURL}=await import('node:url');
 const {adminSession}=await import(pathToFileURL(join(root,'tools','lib.mjs')).href);
 const port=await new Promise((ok,fail)=>{const server=createServer();server.once('error',fail);server.listen(0,'127.0.0.1',()=>{const {port}=server.address();server.close(()=>ok(port));});});
 const dir=fixture(),work=join(dir,'w'),origin='http://127.0.0.1:'+port;
 const child=spawn(process.execPath,[join(root,'dist','tools','load.mjs'),'--profile=smoke','--enemies=0','--work='+work,'--host-label=local-test','--port='+port],{cwd:root,windowsHide:true,stdio:['ignore','ignore','pipe']});
 let stderr='';child.stderr.on('data',chunk=>{stderr+=chunk;});
 const exited=new Promise(ok=>child.on('exit',code=>ok(code)));
 const sleep=ms=>new Promise(ok=>setTimeout(ok,ms));
 const snapshot=async()=>{const response=await fetch(origin+'/api/snapshot',{signal:AbortSignal.timeout(5000)});return response.status===200?response.json():null;};
 try{
  // Setup is over once both players joined and the world runs without any pause reason.
  let ready=null;for(const start=Date.now();Date.now()-start<120000&&!ready;await sleep(250)){try{const view=await snapshot();if(view&&view.players.length>=2&&view.pauseReasons.length===0)ready=view;}catch{}}
  assert.ok(ready,'setup did not finish: '+stderr);
  const token=/^ADMIN_TOKEN=(.*)$/m.exec(readFileSync(join(work,'synthetic.env'),'utf8'))[1].trim();
  const admin=await adminSession(origin,token);
  const paused=await admin.command({type:'admin-time',paused:true},{mapId:ready.map.id,phaseId:ready.run.phaseId});
  assert.equal(paused.body.ok,true,JSON.stringify(paused.body));
  let resumedAfterMs=null;const t0=Date.now();
  for(;Date.now()-t0<20000&&resumedAfterMs===null;await sleep(100)){try{const view=await snapshot();if(view&&!view.pauseReasons.includes('admin'))resumedAfterMs=Date.now()-t0;}catch{}}
  assert.ok(resumedAfterMs!==null,'the world stayed on the admin pause');
  assert.equal(await exited,0,stderr);
  const receipt=JSON.parse(readFileSync(join(work,'load-receipt.json'),'utf8'));
  assert.equal(receipt.completed,true);
  assert.ok(Number.isInteger(receipt.harness.unpauseRetries)&&receipt.harness.unpauseRetries>=1,JSON.stringify(receipt.harness));
  assert.equal(existsSync(join(work,'load-receipt.json')),true);
 }finally{if(child.exitCode===null)child.kill();await exited;}
});
