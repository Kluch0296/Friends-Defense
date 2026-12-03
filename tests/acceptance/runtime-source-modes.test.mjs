import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fixture,secret,root} from '../helpers.mjs';
import {port,ready,halt} from './production-harness.mjs';

// Synthetic, non-secret sentinel inherited from the parent environment; it must never win over a selected source.
const inheritedDiscord='inherited-private-discord-sentinel';
const runtimeNames=['ADMIN_TOKEN','DISCORD_TOKEN','HOST','PORT','DATA_DIR','PUBLIC_ORIGIN','COOKIE_SECURE'];

// Start from the parent environment with every runtime variable removed, so each test controls exactly what is inherited.
function baseEnv(overrides){
 const env={...process.env};
 for(const name of runtimeNames)delete env[name];
 return {...env,...overrides};
}

function spawnMain(args,env){
 const child=spawn(process.execPath,['dist/main.js',...args],{cwd:root,windowsHide:true,env});
 let log='';
 child.stdout.on('data',d=>{log+=d;});
 child.stderr.on('data',d=>{log+=d;});
 return {child,log:()=>log};
}

// Synthetic discord access fixture: the launcher never reads the repo-root .discord-access.json.
function accessFile(dir){
 const file=join(dir,'synthetic access fixture.json');
 writeFileSync(file,'{"allowedUserIds":[]}');
 return '--discord-access-file='+file;
}

function envText(dir,p,extra=''){
 return 'ADMIN_TOKEN='+secret+'\nDISCORD_TOKEN=\nHOST=127.0.0.1\nPORT='+p+'\nDATA_DIR='+JSON.stringify(dir)+'\nPUBLIC_ORIGIN=http://127.0.0.1:'+p+'\nCOOKIE_SECURE=false\n'+extra;
}

test('service source uses inherited service variables; empty DISCORD_TOKEN keeps Discord disabled',{timeout:60000},async()=>{
 const dir=fixture(),p=await port(),url='http://127.0.0.1:'+p;
 const instance=spawnMain(['--service-env',accessFile(dir)],baseEnv({ADMIN_TOKEN:secret,DISCORD_TOKEN:'',HOST:'127.0.0.1',PORT:String(p),DATA_DIR:dir,PUBLIC_ORIGIN:'http://127.0.0.1:'+p,COOKIE_SECURE:'false'}));
 try{
  assert.deepEqual(await ready(instance,url),{ok:true,ready:true,discord:'disabled'});
  assert.equal(existsSync(join(dir,'world.sqlite')),true);
  assert.equal(instance.log().includes(secret),false);
 }finally{await halt(instance);}
});

test('service source without ADMIN_TOKEN fails with ADMIN_TOKEN_REQUIRED and echoes no secret',{timeout:60000},async()=>{
 const dir=fixture(),p=await port();
 const instance=spawnMain(['--service-env',accessFile(dir)],baseEnv({DISCORD_TOKEN:'',HOST:'127.0.0.1',PORT:String(p),DATA_DIR:dir,PUBLIC_ORIGIN:'http://127.0.0.1:'+p,COOKIE_SECURE:'false'}));
 await once(instance.child,'exit');
 assert.equal(instance.child.exitCode,1);
 assert.match(instance.log(),/ADMIN_TOKEN_REQUIRED/);
 assert.equal(instance.log().includes(secret),false);
});

test('selected file without a DISCORD_TOKEN key overrides an inherited token and stays disabled',{timeout:60000},async()=>{
 const dir=fixture(),p=await port(),url='http://127.0.0.1:'+p;
 const file=join(dir,'synthetic-no-discord.env');
 writeFileSync(file,'ADMIN_TOKEN='+secret+'\nHOST=127.0.0.1\nPORT='+p+'\nDATA_DIR='+JSON.stringify(dir)+'\nPUBLIC_ORIGIN=http://127.0.0.1:'+p+'\nCOOKIE_SECURE=false\n');
 const instance=spawnMain(['--config-env='+file,accessFile(dir)],baseEnv({DISCORD_TOKEN:inheritedDiscord,ADMIN_TOKEN:'inherited-private-admin-sentinel-that-is-not-used'}));
 try{
  assert.deepEqual(await ready(instance,url),{ok:true,ready:true,discord:'disabled'});
  assert.equal(instance.log().includes(inheritedDiscord),false);
 }finally{await halt(instance);}
});

test('selected file PORT and DATA_DIR are authoritative over inherited values',{timeout:60000},async()=>{
 const dir=fixture(),other=fixture(),p=await port(),url='http://127.0.0.1:'+p;
 const file=join(dir,'synthetic-authoritative.env');
 writeFileSync(file,envText(dir,p));
 const instance=spawnMain(['--config-env='+file,accessFile(dir)],baseEnv({PORT:'1',DATA_DIR:other,DISCORD_TOKEN:inheritedDiscord}));
 try{
  assert.deepEqual(await ready(instance,url),{ok:true,ready:true,discord:'disabled'});
  assert.equal(existsSync(join(dir,'world.sqlite')),true);
  assert.equal(readdirSync(other).length,0);
 }finally{await halt(instance);}
});

test('duplicate or conflicting source modes exit 1 with CONFIG_SOURCE_REQUIRED and echo no secret or sentinel',{timeout:120000},async()=>{
 const dir=fixture(),a=join(dir,'synthetic-source-a.env'),b=join(dir,'synthetic-source-b.env');
 writeFileSync(a,envText(dir,1));
 writeFileSync(b,envText(dir,2));
 const access=accessFile(dir);
 const cases=[
  ['--service-env','--service-env',access],
  ['--config-env='+a,'--config-env='+a,access],
  ['--config-env='+a,'--config-env='+b,access],
 ];
 for(const args of cases){
  const instance=spawnMain(args,baseEnv({ADMIN_TOKEN:secret,DISCORD_TOKEN:inheritedDiscord}));
  await once(instance.child,'exit');
  assert.equal(instance.child.exitCode,1,'exit code for '+args.join(' '));
  const log=instance.log();
  assert.match(log,/CONFIG_SOURCE_REQUIRED/);
  assert.equal(log.includes(secret),false);
  assert.equal(log.includes(inheritedDiscord),false);
 }
});

test('package start script selects .env by text only and is never executed',{timeout:10000},()=>{
 const pkg=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
 assert.equal(pkg.scripts.start,'node dist/main.js --config-env=.env');
});
