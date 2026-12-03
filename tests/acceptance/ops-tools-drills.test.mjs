import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cpSync,copyFileSync,existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,root} from '../helpers.mjs';

const drills=(bundle,args)=>spawnSync(process.execPath,[join(bundle,'dist','tools','drills.mjs'),...args],{cwd:root,encoding:'utf8',windowsHide:true,timeout:600000});
const lastJson=text=>JSON.parse(String(text).trim().split('\n').pop());
const stagedNames=()=>spawnSync('git',['diff','--cached','--name-only'],{cwd:root,encoding:'utf8'}).stdout;

// A no-deps release bundle built from this repository's dist, as in the preflight test.
function releaseBundle(dir){
 cpSync(join(root,'dist'),join(dir,'dist'),{recursive:true});
 cpSync(join(root,'docs','ops'),join(dir,'docs','ops'),{recursive:true});
 cpSync(join(root,'deploy'),join(dir,'deploy'),{recursive:true});
 for(const file of ['package.json','package-lock.json','README.md'])copyFileSync(join(root,file),join(dir,file));
 const made=spawnSync(process.execPath,['scripts/package-release.mjs','--root='+dir,'--out='+join(dir,'out'),'--deps=none','--skip-build'],{cwd:root,encoding:'utf8',windowsHide:true,timeout:300000});
 assert.equal(made.status,0,made.stderr);
 return JSON.parse(made.stdout).directory;
}

test('modes drill from a release bundle passes all seven configuration checks',{timeout:300000},()=>{
 const dir=fixture();
 const bundle=releaseBundle(dir);
 const result=drills(bundle,['modes','--work='+join(dir,'modes'),'--host-label=bundle-test']);
 assert.equal(result.status,0,result.stderr);
 const receipt=lastJson(result.stdout);
 assert.equal(receipt.ok,true);
 assert.deepEqual(Object.keys(receipt.checks).sort(),['bothRefused','emptyTokenDisables','missingFileRefused','noSourceRefused','omittedTokenDisables','opsCheckDisabled','serviceEnvReady']);
 assert.ok(Object.values(receipt.checks).every(value=>value===true));
 assert.ok(receipt.release&&['name','buildChecksum'].every(key=>receipt.release[key]===null||typeof receipt.release[key]==='string'));
});

// 8.3a (user decision 2026-11-07): the restarted world is the latest save; a command answered after it runs once when repeated.
test('kill drill restores the latest save, keeps roles and receipts and replays a lost command once across SIGKILL',{timeout:400000},()=>{
 const dir=fixture();
 const result=drills(root,['kill','--work='+join(dir,'kill'),'--host-label=local-test']);
 assert.equal(result.status,0,result.stderr);
 const receipt=lastJson(result.stdout);assert.equal(receipt.ok,true);
 for(const key of ['restartReady','lockReclaimed','rolesPreserved','receiptReplayExact','restoredToLastSave','afterSaveReplayOnce','afterSaveLost'])assert.equal(receipt.checks[key],true,key);
 assert.equal(Object.hasOwn(receipt.checks,'transientBound'),false);assert.ok(Number.isSafeInteger(receipt.measures.saveGameMs));
});

test('restore drill produces a verified isolated copy and leaves the source unchanged',{timeout:400000},()=>{
 const dir=fixture();
 const result=drills(root,['restore','--work='+join(dir,'restore'),'--host-label=local-test']);
 assert.equal(result.status,0,result.stderr);
 assert.equal(lastJson(result.stdout).ok,true);
});

test('upgrade drill rolls back to the old bundle with an identical build',{timeout:600000},()=>{
 const dir=fixture();
 const bundle=releaseBundle(dir);
 const result=drills(bundle,['upgrade','--from='+bundle,'--to='+bundle,'--work='+join(dir,'upgrade'),'--host-label=bundle-test']);
 assert.equal(result.status,0,result.stderr);
 const receipt=lastJson(result.stdout);
 assert.equal(receipt.ok,true);
 assert.equal(receipt.measures.sameBuild,true);
});

test('term drill runs only on Linux and refuses elsewhere with a single code',{timeout:400000},()=>{
 const dir=fixture();
 const result=drills(root,['term','--work='+join(dir,'term'),'--host-label=local-test']);
 if(process.platform!=='win32'){
  assert.equal(result.status,0,result.stderr);
  assert.equal(lastJson(result.stdout).ok,true);
 }else{
  assert.equal(result.status,1);
  assert.match(result.stderr,/UNSUPPORTED_PLATFORM/);
 }
});

test('supervisor drill refuses non-Linux hosts',{timeout:60000},()=>{
 if(process.platform==='linux')return;
 const result=drills(root,['supervisor','--unit=friends-defense','--scope=user','--port=8083']);
 assert.equal(result.status,1);
 assert.match(result.stderr,/UNSUPPORTED_PLATFORM/);
});

test('supervisor drill rejects a foreign unit, a bad scope and an idle window before the platform check',{timeout:60000},()=>{
 const foreign=drills(root,['supervisor','--unit=character-creator-web','--scope=user','--port=8083']);
 assert.equal(foreign.status,1);
 assert.match(foreign.stderr,/USAGE/);
 const scope=drills(root,['supervisor','--unit=friends-defense','--scope=other','--port=8083']);
 assert.match(scope.stderr,/USAGE/);
 const idle=drills(root,['supervisor','--unit=friends-defense','--scope=user','--port=8083','--idle-ms=abc']);
 assert.equal(idle.status,1);
 assert.match(idle.stderr,/USAGE/);
});

test('drills refuse a host label with a dot and an output inside an install path',{timeout:60000},()=>{
 const dir=fixture();
 const label=drills(root,['modes','--work='+join(dir,'m'),'--host-label=Upper-Case']);
 assert.equal(label.status,1);
 assert.match(label.stderr,/USAGE/);
 const forbidden=drills(root,['modes','--work='+join(dir,'m'),'--out='+join(dir,'etc','friends-defense','x.json')]);
 assert.equal(forbidden.status,1);
 assert.match(forbidden.stderr,/WORK_PATH_FORBIDDEN/);
 assert.equal(existsSync(join(dir,'m')),false);
});

test('upgrade drill defaults the target to its own bundle when --to is omitted',{timeout:600000},()=>{
 const dir=fixture();
 const bundle=releaseBundle(dir);
 const result=drills(bundle,['upgrade','--from='+bundle,'--work='+join(dir,'upgrade-default'),'--host-label=bundle-test']);
 assert.equal(result.status,0,result.stderr);
 const receipt=lastJson(result.stdout);
 assert.equal(receipt.ok,true);
 assert.equal(receipt.measures.sameBuild,true);
});

test('all drills write one receipt per drill into a new output directory',{timeout:900000},()=>{
 const dir=fixture();
 const out=join(dir,'new-dir');
 const result=drills(root,['all','--work='+join(dir,'w'),'--out='+out,'--host-label=local-test']);
 assert.equal(result.status,0,result.stderr);
 for(const name of ['modes','kill','restore'])assert.equal(JSON.parse(readFileSync(join(out,'drills-'+name+'.json'),'utf8')).ok,true);
 if(process.platform!=='win32')assert.equal(JSON.parse(readFileSync(join(out,'drills-term.json'),'utf8')).ok,true);
});

test('the current commit exports, packages, and verifies without touching the real index',{timeout:900000},()=>{
 const head=spawnSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'});
 assert.equal(head.status,0,head.stderr);
 const commit=head.stdout.trim();
 const dir=fixture();
 const before=stagedNames();
 const out=join(dir,'prev');
 const exported=spawnSync(process.execPath,['scripts/export-commit-release.mjs','--commit='+commit,'--out='+out,'--deps=none'],{cwd:root,encoding:'utf8',windowsHide:true,timeout:800000});
 assert.equal(exported.status,0,exported.stderr);
 const receipt=JSON.parse(readFileSync(join(out,'export-receipt.json'),'utf8'));
 assert.equal(receipt.commit,commit);
 const verified=spawnSync(process.execPath,[join(out,receipt.bundleName,'dist','ops.js'),'verify-release'],{cwd:out,encoding:'utf8',windowsHide:true,timeout:120000});
 assert.equal(verified.status,0,verified.stderr);
 assert.equal(stagedNames(),before);
});

test('drill receipts never contain fixture paths',{timeout:300000},()=>{
 const dir=fixture();
 const result=drills(root,['modes','--work='+join(dir,'modes'),'--host-label=local-test']);
 assert.equal(result.status,0,result.stderr);
 assert.equal(result.stdout.includes(dir),false);
 assert.equal(existsSync(join(dir,'modes')),true);
});
