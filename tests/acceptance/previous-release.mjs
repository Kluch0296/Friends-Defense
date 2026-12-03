// Package H helper (test infrastructure only): exports the previous release from git objects into a temporary directory.
// Uses only a temporary GIT_INDEX_FILE; the real index, HEAD, refs and stash are never touched. Env files and the
// private Discord access file are filtered out of the export.
import {spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {root} from '../helpers.mjs';

const stagedNames=()=>{const r=spawnSync('git',['diff','--cached','--name-only'],{cwd:root,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout;};
const forbidden=path=>{const base=path.split('/').pop();return /^\.env/.test(base)||base==='.discord-access.json';};

export function buildPreviousRelease(workDir,commit){
 assert.match(commit,/^[0-9a-f]{40}$/,'FD_PREVIOUS_RELEASE_COMMIT must be a full Git commit SHA');
 const prev=join(workDir,'prev'),index=join(workDir,'prev.index');
 const env={...process.env,GIT_INDEX_FILE:index};
 const before=stagedNames();

 let r=spawnSync('git',['read-tree',commit],{cwd:root,env,encoding:'utf8'});
 assert.equal(r.status,0,'read-tree failed: '+r.stderr);

 const listed=spawnSync('git',['ls-tree','-r','--name-only','-z',commit,'--','src','web','public','config','scripts','package.json'],{cwd:root,encoding:'utf8'});
 assert.equal(listed.status,0,'ls-tree failed: '+listed.stderr);
 const files=listed.stdout.split('\0').filter(Boolean).filter(f=>!forbidden(f));
 assert.ok(files.some(f=>f==='src/infrastructure/migrations.ts'),'previous release has no migrations.ts');

 mkdirSync(prev,{recursive:true});
 r=spawnSync('git',['checkout-index','-f','-z','--stdin','--prefix='+prev.replaceAll('\\','/')+'/'],{cwd:root,env,input:files.join('\0')+'\0',encoding:'utf8'});
 assert.equal(r.status,0,'checkout-index failed: '+r.stderr);

 const migrations=readFileSync(join(prev,'src','infrastructure','migrations.ts'),'utf8');
 assert.ok(migrations.includes('SCHEMA_VERSION=3'),'previous release is not schema 3');

 r=spawnSync(process.execPath,['scripts/build.mjs'],{cwd:prev,encoding:'utf8',windowsHide:true,timeout:240000});
 assert.equal(r.status,0,'previous release build failed: '+r.stderr);

 assert.equal(stagedNames(),before,'real index changed while exporting the previous release');
 return {root:prev,mainJs:join(prev,'dist','main.js'),fileCount:files.length};
}
