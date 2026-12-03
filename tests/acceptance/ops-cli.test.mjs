import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {createHash} from 'node:crypto';import {readFileSync,writeFileSync,existsSync,readdirSync} from 'node:fs';import {join} from 'node:path';import {DatabaseSync} from 'node:sqlite';import {fixture,environment,secret,root} from '../helpers.mjs';import {port,launch,halt,send,ready,crash,adminActivity} from './production-harness.mjs';

const sentinels=['inherited-private-discord-sentinel','inherited-private-admin-sentinel'.repeat(2)];
const inherited={...process.env,DISCORD_TOKEN:sentinels[0],ADMIN_TOKEN:sentinels[1]};
const ops=(args,env=inherited)=>spawnSync(process.execPath,['dist/ops.js',...args],{cwd:root,env,encoding:'utf8',windowsHide:true,timeout:60000});
const sha256=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const noSecrets=result=>{const text=result.stdout+result.stderr;return !text.includes(secret)&&!text.includes(sentinels[0])&&!text.includes(sentinels[1]);};
const durableImage=dir=>{const db=new DatabaseSync(join(dir,'world.sqlite'),{readOnly:true});try{return ['identities','command_receipts','custody_events'].map(table=>JSON.stringify(db.prepare('SELECT * FROM '+table).all()));}finally{db.close();}};

test('ops version reports the built identity and does not link discord or ws',{timeout:60000},()=>{
 const result=ops(['version']);assert.equal(result.status,0,result.stderr);const version=JSON.parse(result.stdout);
 assert.equal(version.ok,true);assert.equal(version.schemaVersion,5);assert.equal(version.buildChecksum,sha256(join(root,'dist/main.js')));assert.equal(noSecrets(result),true);
 const text=readFileSync(join(root,'dist/ops.js'),'utf8');assert.equal(text.includes('"discord.js"'),false);assert.equal(text.includes('from "ws"'),false);
});

test('ops check reads only the selected source and never prints secrets',{timeout:60000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p);
 const result=ops(['check','--config-env='+file]);assert.equal(result.status,0,result.stderr);const check=JSON.parse(result.stdout);
 assert.equal(check.source,'file');assert.equal(check.discord,'disabled');assert.equal(check.adminToken,'present');assert.deepEqual(check.world,{state:'absent',schemaVersion:null});assert.equal(noSecrets(result),true);
 const service=ops(['check','--service-env'],{ADMIN_TOKEN:secret,DISCORD_TOKEN:'',PORT:String(p),DATA_DIR:dir,HOST:'127.0.0.1',PUBLIC_ORIGIN:'http://127.0.0.1:'+p,COOKIE_SECURE:'false'});
 assert.equal(service.status,0,service.stderr);assert.equal(JSON.parse(service.stdout).source,'service');assert.equal(JSON.parse(service.stdout).discord,'disabled');assert.equal(noSecrets(service),true);
 const noAdmin=join(dir,'no-admin.env');writeFileSync(noAdmin,'PORT='+p+'\nDATA_DIR='+JSON.stringify(dir)+'\n');
 const cases=[
  [[ 'check'],{},'CONFIG_SOURCE_REQUIRED'],
  [['check','--config-env'],{},'CONFIG_SOURCE_REQUIRED'],
  [['check','--config-env='+file,'--service-env'],{},'CONFIG_SOURCE_REQUIRED'],
  [['check','--config-env='+join(dir,'missing.env')],{},'CONFIG_FILE_UNREADABLE'],
  [['check','--config-env='+noAdmin],{},'ADMIN_TOKEN_REQUIRED'],
 ];
 for(const [args,env,code] of cases){const failed=ops(args,{...inherited,...env});assert.equal(failed.status,1,args.join(' '));assert.match(failed.stderr,new RegExp('Операция остановлена: '+code+'\\.'));assert.equal(noSecrets(failed),true);}
});

test('ops backup refuses a live owner, then a crashed world backs up, verifies and restores in isolation',{timeout:180000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p),url='http://127.0.0.1:'+p;
 const dir2=fixture(),p2=await port(),file2=environment(dir2,p2),url2='http://127.0.0.1:'+p2;
 let instance=launch(file);
 try{
  await ready(instance,url);
  const joined=await send(dir,{receipt:'ops_join',displayName:'Ира'});assert.equal(joined.ok,true);
  const live=ops(['backup','--config-env='+file]);assert.equal(live.status,1);assert.match(live.stderr,/Операция остановлена: OWNER_LIVE\./);assert.equal(existsSync(join(dir,'backups'))&&readdirSync(join(dir,'backups')).length>0,false);
  // 8.3a T3: a crash restores the latest save; the only player's pause save keeps the join.
  assert.equal((await adminActivity(url,'manual-passive',{requestId:'ops_save_pause'})).code,'ADMIN_PLAYER_ACTIVITY');
  await crash(instance);
  const before=durableImage(dir);
  const backup=ops(['backup','--config-env='+file]);assert.equal(backup.status,0,backup.stderr);const created=JSON.parse(backup.stdout);assert.equal(created.ok,true);assert.equal(created.schemaVersion,5);
  assert.deepEqual(durableImage(dir),before);
  const verified=ops(['verify','--backup='+created.file]);assert.equal(verified.status,0,verified.stderr);assert.equal(JSON.parse(verified.stdout).ok,true);
  const restored=ops(['restore','--config-env='+file2,'--backup='+created.file]);assert.equal(restored.status,0,restored.stderr);const result=JSON.parse(restored.stdout);assert.equal(result.ok,true);assert.equal(result.replacedDirectory,null);
  assert.equal(noSecrets(backup)&&noSecrets(restored),true);
  instance=launch(file2);await ready(instance,url2);
  assert.equal((await (await fetch(url2+'/api/snapshot')).json()).players[0].id,joined.data.playerId);
  assert.deepEqual(await send(dir2,{receipt:'ops_join',displayName:'Ира'}),joined);
  assert.deepEqual(durableImage(dir),before);
 }finally{await halt(instance);}
});

test('ops rejects unknown commands, duplicate options and source arguments that do not apply',{timeout:60000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p);
 const cases=[
  [['bogus']],
  [[]],
  [['verify']],
  [['backup','--config-env='+file,'--out=/a','--out=/b']],
  [['version','--service-env']],
  [['verify','--backup=x.sqlite','--config-env='+file]],
  [['restore','--config-env='+file,'--backup=x.sqlite','--allow-build-mismatch=yes']],
  [['version','--out=/a']],
 ];
 for(const [args] of cases){const result=ops(args);assert.equal(result.status,1,args.join(' '));assert.match(result.stderr,/Операция остановлена: USAGE\./);assert.equal(noSecrets(result),true);}
});

test('ops verify-release is no longer usage and refuses a directory without a release manifest',{timeout:60000},()=>{
 const dir=fixture();
 for(const args of [['verify-release'],['verify-release','--root='+dir]]){const result=ops(args);assert.equal(result.status,1,args.join(' '));assert.match(result.stderr,/Операция остановлена: RELEASE_MANIFEST_INVALID\./);assert.equal(noSecrets(result),true);}
 const usage=ops(['verify-release','--config-env=x.env']);assert.equal(usage.status,1);assert.match(usage.stderr,/Операция остановлена: USAGE\./);
});

// 8.3a P5: usage and source errors for saves and restore --save come before any world is touched; a missing world is refused.
test('ops saves and restore --save refuse bad options, missing sources and a missing world without writing anything',{timeout:60000},async()=>{
 const dir=fixture(),p=await port(),file=environment(dir,p);
 const cases=[
  [['restore','--config-env='+file,'--save=0'],'USAGE'],
  [['restore','--config-env='+file,'--save=01'],'USAGE'],
  [['restore','--config-env='+file,'--save=1','--backup=x.sqlite'],'USAGE'],
  [['restore','--config-env='+file,'--save=1','--allow-build-mismatch'],'USAGE'],
  [['restore','--config-env='+file],'USAGE'],
  [['saves','--config-env='+file,'--out=x'],'USAGE'],
  [['saves'],'CONFIG_SOURCE_REQUIRED'],
  [['restore','--save=1'],'CONFIG_SOURCE_REQUIRED'],
  [['saves','--config-env='+file],'NO_WORLD'],
  [['restore','--config-env='+file,'--save=1'],'NO_WORLD'],
 ];
 for(const [args,code] of cases){const result=ops(args);assert.equal(result.status,1,args.join(' '));assert.match(result.stderr,new RegExp('Операция остановлена: '+code+'\.'));assert.equal(noSecrets(result),true);}
 assert.equal(existsSync(join(dir,'world.sqlite')),false);assert.equal(readdirSync(dir).some(name=>name.startsWith('replaced-')),false);
});
