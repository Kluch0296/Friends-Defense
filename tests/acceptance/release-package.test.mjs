import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {copyFileSync,cpSync,existsSync,mkdirSync,readdirSync,readFileSync,statSync,writeFileSync,appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {environment,fixture,root} from '../helpers.mjs';
import {port,ready,crash,halt} from './production-harness.mjs';

const packager=(args)=>spawnSync(process.execPath,['scripts/package-release.mjs',...args],{cwd:root,encoding:'utf8',windowsHide:true,timeout:120000});
const verifier=(directory,args=[])=>spawnSync(process.execPath,['dist/ops.js','verify-release',...args],{cwd:directory,encoding:'utf8',windowsHide:true,timeout:60000});

// A synthetic source tree holding the allowlisted inputs plus forbidden sentinels created by this test.
function fakeRoot(){
 const dir=fixture();
 cpSync(join(root,'dist'),join(dir,'dist'),{recursive:true});
 cpSync(join(root,'docs','ops'),join(dir,'docs','ops'),{recursive:true});
 cpSync(join(root,'deploy'),join(dir,'deploy'),{recursive:true});
 for(const file of ['package.json','package-lock.json','README.md'])copyFileSync(join(root,file),join(dir,file));
 return dir;
}

function listFiles(directory,relative=''){
 const out=[];
 for(const entry of readdirSync(join(directory,relative),{withFileTypes:true})){
  const path=relative?relative+'/'+entry.name:entry.name;
  if(entry.isDirectory())out.push(...listFiles(directory,path));
  else out.push(path);
 }
 return out;
}

test('release bundle copies only allowlisted files, excludes sentinels and verifies until modified',{timeout:180000},()=>{
 const dir=fakeRoot();
 const sentinels={env:'sentinel-env-'+randomUUID(),local:'sentinel-local-'+randomUUID(),access:'sentinel-access-'+randomUUID(),data:'sentinel-data-'+randomUUID(),src:'sentinel-src-'+randomUUID()};
 writeFileSync(join(dir,'.env'),'ADMIN_TOKEN='+sentinels.env+'\n');
 writeFileSync(join(dir,'.env.local'),'ADMIN_TOKEN='+sentinels.local+'\n');
 writeFileSync(join(dir,'.discord-access.json'),'{"allowedUserIds":["'+sentinels.access+'"]}');
 mkdirSync(join(dir,'data'));writeFileSync(join(dir,'data','world.sqlite'),sentinels.data);
 mkdirSync(join(dir,'src'));writeFileSync(join(dir,'src','x.ts'),'export const x = "'+sentinels.src+'";\n');
 const out=join(dir,'out');
 const made=packager(['--root='+dir,'--out='+out,'--deps=none','--skip-build']);
 assert.equal(made.status,0,made.stderr);
 const {directory,name,files}=JSON.parse(made.stdout);
 assert.equal(name.startsWith('friends-defense-0.1.0-'),true);
 assert.deepEqual(readdirSync(directory).sort(),['README.md','SHA256SUMS','deploy','dist','docs','package-lock.json','package.json','release-manifest.json']);
 const all=listFiles(directory);
 assert.equal(files,all.length-2);
 for(const file of all){
  const bytes=readFileSync(join(directory,file));
  for(const sentinel of Object.values(sentinels))assert.equal(bytes.includes(sentinel),false,file);
  assert.equal(/(^|\/)\.env|\.discord-access\.json$|\.sqlite(-wal|-shm)?$|^src\//.test(file),false,file);
 }
 const manifest=JSON.parse(readFileSync(join(directory,'release-manifest.json'),'utf8'));
 assert.equal(manifest.dependencies.mode,'none');
 assert.equal(manifest.dependencies.nodeModules,null);
 assert.equal(manifest.scan.findings,0);
 const ok=verifier(directory);
 assert.equal(ok.status,0,ok.stderr);
 assert.equal(JSON.parse(ok.stdout).ok,true);
 appendFileSync(join(directory,'README.md'),'\n');
 const modified=verifier(directory);
 assert.equal(modified.status,1);
 assert.match(modified.stderr,/Операция остановлена: RELEASE_MODIFIED\./);
});

test('a forbidden file inside the allowlist stops packaging before any bundle is created',{timeout:120000},()=>{
 const dir=fakeRoot();
 writeFileSync(join(dir,'dist','.env'),'ADMIN_TOKEN=sentinel-forbidden-'+randomUUID()+'\n');
 const out=join(dir,'out');
 const result=packager(['--root='+dir,'--out='+out,'--deps=none','--skip-build']);
 assert.equal(result.status,1);
 assert.match(result.stderr,/RELEASE_FORBIDDEN_FILE/);
 assert.equal(existsSync(out),false);
});

test('a discord-access sentinel basename inside the allowlist stops packaging before any bundle is created',{timeout:120000},()=>{
 const dir=fakeRoot();
 writeFileSync(join(dir,'dist','private-discord-access-sentinel.json'),'{"sentinel":"'+randomUUID()+'"}\n');
 const out=join(dir,'out');
 const result=packager(['--root='+dir,'--out='+out,'--deps=none','--skip-build']);
 assert.equal(result.status,1);
 assert.match(result.stderr,/RELEASE_FORBIDDEN_FILE/);
 assert.equal(existsSync(out),false);
});

test('a dependency-free bundle inside test-results starts, survives SIGKILL and restarts on dist',{timeout:180000},async()=>{
 const dir=fakeRoot();
 const out=join(dir,'out');
 const made=packager(['--root='+dir,'--out='+out,'--deps=none','--skip-build']);
 assert.equal(made.status,0,made.stderr);
 const {directory}=JSON.parse(made.stdout);
 const dataDir=fixture(),p=await port(),file=environment(dataDir,p),url='http://127.0.0.1:'+p;
 const access=join(dataDir,'synthetic access fixture.json');writeFileSync(access,'{"allowedUserIds":[]}');
 const launchBundle=()=>{
  const child=spawn(process.execPath,[join(directory,'dist','main.js'),'--config-env='+file,'--discord-access-file='+access],{cwd:directory,windowsHide:true,env:{...process.env,DISCORD_TOKEN:'inherited-private-discord-sentinel',ADMIN_TOKEN:'inherited-private-admin-sentinel'}});
  let log='';child.stdout.on('data',d=>{log+=d;});child.stderr.on('data',d=>{log+=d;});
  return {child,log:()=>log};
 };
 let instance=launchBundle();
 try{
  const first=await ready(instance,url);
  assert.equal(first.discord,'disabled');
  await crash(instance);
  instance=launchBundle();
  const second=await ready(instance,url);
  assert.equal(second.discord,'disabled');
 }finally{await halt(instance);}
 assert.equal(statSync(join(dataDir,'world.sqlite')).size>0,true);
});
