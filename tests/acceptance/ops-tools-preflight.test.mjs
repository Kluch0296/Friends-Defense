import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync,cpSync,existsSync,mkdirSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {homedir,hostname} from 'node:os';
import {join} from 'node:path';
import {parseEnv} from 'node:util';
import {pathToFileURL} from 'node:url';
import {fixture,moduleAt,root} from '../helpers.mjs';

const lib=()=>import(pathToFileURL(join(root,'dist','tools','lib.mjs')).href);
const preflight=(args,cwd=root)=>spawnSync(process.execPath,[join(cwd,'dist','tools','preflight.mjs'),...args],{cwd,encoding:'utf8',windowsHide:true,timeout:120000});

test('preflight reports this host in repo mode without leaking host identity',{timeout:180000},()=>{
 const result=preflight(['--host-label=local-test']);
 assert.equal(result.status,0,result.stderr);
 const report=JSON.parse(result.stdout);
 assert.equal(report.format,1);assert.equal(report.host.label,'local-test');
 assert.equal(report.node.satisfies,true);
 assert.equal(report.sqlite.wal,true);assert.equal(report.sqlite.backupIntegrity,true);
 assert.equal(report.icu.cyrillicLower,true);assert.equal(report.icu.nfc,true);
 assert.equal(report.bundle.mode,'repo');
 assert.equal(result.stdout.includes(hostname()),false);
 assert.equal(result.stdout.includes(homedir()),false);
});

test('preflight refuses a host label with a dot before probing',{timeout:60000},()=>{
 const result=preflight(['--host-label=bad.label']);
 assert.equal(result.status,1);
 assert.match(result.stderr,/USAGE/);
 assert.equal(result.stdout,'');
});

test('preflight verifies a no-deps release bundle with no native addons or dev dependencies',{timeout:300000},()=>{
 const dir=fixture();
 cpSync(join(root,'dist'),join(dir,'dist'),{recursive:true});
 cpSync(join(root,'docs','ops'),join(dir,'docs','ops'),{recursive:true});
 cpSync(join(root,'deploy'),join(dir,'deploy'),{recursive:true});
 for(const file of ['package.json','package-lock.json','README.md'])copyFileSync(join(root,file),join(dir,file));
 const made=spawnSync(process.execPath,['scripts/package-release.mjs','--root='+dir,'--out='+join(dir,'out'),'--deps=none','--skip-build'],{cwd:root,encoding:'utf8',windowsHide:true,timeout:120000});
 assert.equal(made.status,0,made.stderr);
 const {directory}=JSON.parse(made.stdout);
 const result=preflight(['--host-label=bundle-test'],directory);
 const report=JSON.parse(result.stdout);
 assert.equal(report.bundle.mode,'bundle');
 assert.equal(report.bundle.verifyRelease,'ok');
 assert.equal(report.bundle.devDepsAbsent,true);
 assert.equal(report.bundle.nativeAddons,0);
});

test('prepareWork refuses install paths and foreign directories, and accepts its own marked directory',{timeout:60000},async()=>{
 const {prepareWork}=await lib();
 const dir=fixture();
 assert.throws(()=>prepareWork(join(dir,'var','lib','friends-defense','work')),{code:'WORK_PATH_FORBIDDEN'});
 assert.throws(()=>prepareWork(join(dir,'etc','friends-defense')),{code:'WORK_PATH_FORBIDDEN'});
 const foreign=join(dir,'foreign');mkdirSync(foreign);
 writeFileSync(join(foreign,'keep.txt'),'not ours');
 assert.throws(()=>prepareWork(foreign),{code:'WORK_DIR_NOT_EMPTY'});
 const own=join(dir,'own-work');
 const first=prepareWork(own);
 assert.equal(prepareWork(own),first);
 assert.equal(existsSync(join(first,'.fd-tool-work')),true);
});

test('writeSyntheticEnv produces exactly seven keys, an empty Discord token and a loadable config',{timeout:60000},async()=>{
 const {writeSyntheticEnv,freePort}=await lib();
 const {parseRuntimeConfig}=await moduleAt('src/infrastructure/runtime-config.ts');
 const dir=fixture(),file=join(dir,'synthetic.env');
 const port=await freePort();
 const made=writeSyntheticEnv(file,{dataDir:dir,port});
 const env=parseEnv(readFileSync(file,'utf8'));
 assert.equal(Object.keys(env).length,7);
 assert.equal(env.DISCORD_TOKEN,'');
 assert.equal(env.ADMIN_TOKEN.length,48);
 assert.equal(env.ADMIN_TOKEN,made.adminToken);
 if(process.platform!=='win32')assert.equal(statSync(file).mode&0o777,0o600);
 const config=parseRuntimeConfig(['--config-env='+file]);
 assert.equal(config.source,'file');assert.equal(config.port,port);assert.equal(config.discordToken,'');
});
