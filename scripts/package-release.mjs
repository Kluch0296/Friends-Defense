// Allowlist release packager: copies only the listed inputs, installs production dependencies offline,
// scans the bundle and writes release-manifest.json and SHA256SUMS.
import {spawnSync} from 'node:child_process';
import {copyFileSync,existsSync,lstatSync,mkdirSync,readdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {scanBundle} from './release-scan.mjs';

class ReleaseError extends Error {
 constructor(code){super(code);this.code=code;}
}
const fail=code=>{throw new ReleaseError(code);};

const REQUIRED=[
 'package.json','package-lock.json','README.md','dist/main.js','dist/ops.js','dist/config/game.json','dist/public/index.html','dist/public/help.html','dist/public/help.js','dist/public/help.css',
 'docs/ops/install.md','docs/ops/operation.md','docs/ops/backup-restore.md','docs/ops/update-rollback.md','docs/ops/network.md','docs/ops/load-and-drills.md',
 'deploy/systemd/friends-defense.service','deploy/systemd/friends-defense.env.example','deploy/examples/local.env.example',
 'deploy/systemd/friends-defense-backup-check.service','deploy/systemd/friends-defense-backup-check.timer','deploy/nftables/friends-defense.nft.example','deploy/nginx/friends-defense.conf.example',
 'dist/tools/lib.mjs','dist/tools/preflight.mjs','dist/tools/load.mjs','dist/tools/drills.mjs',
];
const ROOT_FILES=['package.json','package-lock.json','README.md'];
const ALLOWED_DIRS=['dist','docs/ops','deploy'];

const sha256=buffer=>createHash('sha256').update(buffer).digest('hex');
const sha256File=file=>sha256(readFileSync(file));

function parseArgs(argv){
 const options={root:undefined,out:undefined,deps:'npm',skipBuild:false};
 for(const arg of argv){
  if(arg==='--skip-build'){options.skipBuild=true;continue;}
  const match=/^--(root|out|deps)=(.+)$/.exec(arg);
  if(!match)fail('USAGE');
  options[match[1]]=match[2];
 }
 if(options.deps!=='npm'&&options.deps!=='none')fail('USAGE');
 return options;
}

function git(root,args){
 const result=spawnSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true});
 return result.status===0?result.stdout:null;
}

// Forbidden by name: any .env* basename (except the deploy/**.env.example examples), any basename containing discord-access, SQLite and lock files.
function forbiddenName(relPath){
 const base=relPath.split('/').pop();
 if(base.startsWith('.env'))return !(relPath.startsWith('deploy/')&&base.endsWith('.env.example'));
 if(base.includes('discord-access'))return true;
 return /\.sqlite(-wal|-shm)?$|\.lock$/.test(base);
}

// Lists the files to copy. Symlinks, forbidden names and any other special entry fail before anything is created.
function collect(root){
 const files=[];
 const check=relPath=>{
  const st=lstatSync(join(root,...relPath.split('/')));
  if(st.isSymbolicLink()||forbiddenName(relPath))fail('RELEASE_FORBIDDEN_FILE');
  return st;
 };
 const walk=relPath=>{
  const st=check(relPath);
  if(st.isDirectory()){
   for(const entry of readdirSync(join(root,...relPath.split('/')))) walk(relPath+'/'+entry);
   return;
  }
  if(!st.isFile())fail('RELEASE_FORBIDDEN_FILE');
  files.push(relPath);
 };
 for(const relPath of ROOT_FILES)walk(relPath);
 for(const dir of ALLOWED_DIRS)walk(dir);
 return files.sort();
}

// Regular files under node_modules, with the bundle-relative POSIX path and sha256.
function nodeModulesEntries(stage){
 const entries=[];
 const walk=relPath=>{
  for(const entry of readdirSync(join(stage,...relPath.split('/')),{withFileTypes:true})){
   const next=relPath+'/'+entry.name;
   if(entry.isSymbolicLink())fail('RELEASE_FORBIDDEN_FILE');
   if(entry.isDirectory())walk(next);
   else if(entry.isFile()){
    if(entry.name.endsWith('.node'))fail('RELEASE_NATIVE_ADDON');
    entries.push([next,sha256File(join(stage,...next.split('/')))]);
   }
  }
 };
 if(existsSync(join(stage,'node_modules')))walk('node_modules');
 return entries;
}

// Deletes regular type-declaration files (.d.ts, .d.mts, .d.cts) under <dir>/node_modules only. Symlinks are never followed.
export function pruneTypeDeclarations(dir){
 const nodeModulesDir=join(dir,'node_modules');
 if(!existsSync(nodeModulesDir))return 0;
 let count=0;
 const walk=relPath=>{
  for(const entry of readdirSync(join(dir,...relPath.split('/')),{withFileTypes:true})){
   const next=relPath+'/'+entry.name;
   if(entry.isSymbolicLink())continue;
   if(entry.isDirectory()){walk(next);continue;}
   if(entry.isFile()&&/\.d\.(ts|mts|cts)$/.test(entry.name)){
    const full=join(dir,...next.split('/'));
    if(lstatSync(full).isFile()){rmSync(full);count++;}
   }
  }
 };
 walk('node_modules');
 return count;
}

function nodeModulesDigest(entries){
 const sorted=[...entries].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
 const text=sorted.map(([path,hash])=>path+'\t'+hash+'\n').join('');
 return {files:sorted.length,sha256:sha256(Buffer.from(text,'utf8'))};
}

function main(){
 const options=parseArgs(process.argv.slice(2));
 const root=resolve(options.root??process.cwd());
 const out=resolve(options.out??join(root,'release'));

 if(options.skipBuild!==true){
  const build=spawnSync(process.execPath,['scripts/build.mjs'],{cwd:root,encoding:'utf8',windowsHide:true});
  if(build.status!==0)fail('RELEASE_BUILD_FAILED');
 }

 const version=String(JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version);
 const headOutput=git(root,['rev-parse','HEAD']);
 const gitCommit=headOutput===null?null:headOutput.trim();
 const statusOutput=gitCommit===null?null:git(root,['status','--porcelain','--untracked-files=no']);
 const gitDirty=statusOutput===null?null:statusOutput.trim().length>0;

 const name='friends-defense-'+version+'-'+(gitCommit===null?'nogit':gitCommit.slice(0,12));
 if(existsSync(join(out,name)))fail('RELEASE_EXISTS');

 for(const relPath of REQUIRED)if(!existsSync(join(root,...relPath.split('/'))))fail('RELEASE_INPUT_MISSING');

 const files=collect(root);

 const stage=join(out,name);
 mkdirSync(stage,{recursive:true});
 for(const relPath of files){
  const destination=join(stage,...relPath.split('/'));
  mkdirSync(dirname(destination),{recursive:true});
  copyFileSync(join(root,...relPath.split('/')),destination);
 }

 let nodeModules=null;
 let prunedTypeDeclarations=0;
 if(options.deps==='npm'){
  const install=spawnSync(process.platform==='win32'?'npm.cmd':'npm',['ci','--omit=dev','--ignore-scripts','--no-bin-links','--offline','--no-audit','--no-fund'],{cwd:stage,shell:true,encoding:'utf8',windowsHide:true});
  if(install.status!==0)fail('RELEASE_DEPS_FAILED');
  prunedTypeDeclarations=pruneTypeDeclarations(stage);
  nodeModules=nodeModulesDigest(nodeModulesEntries(stage));
 }

 const scan=scanBundle(stage);
 if(scan.findings.length>0)fail('RELEASE_SCAN_FAILED');

 const versionRun=spawnSync(process.execPath,['dist/ops.js','version'],{cwd:stage,encoding:'utf8',windowsHide:true});
 if(versionRun.status!==0)fail('RELEASE_VERIFY_FAILED');
 const identity=JSON.parse(versionRun.stdout);

 const fileEntries=files.map(relPath=>{
  const full=join(stage,...relPath.split('/'));
  return {path:relPath,bytes:lstatSync(full).size,sha256:sha256File(full)};
 });
 const manifest={
  format:1,name,version,gitCommit,gitDirty,
  createdAtUtc:new Date().toISOString(),
  node:'>=24.18.1 <25',
  schemaVersion:identity.schemaVersion,
  buildChecksum:identity.buildChecksum,
  configChecksum:identity.configChecksum,
  dependencies:{mode:options.deps,packageLockSha256:sha256File(join(stage,'package-lock.json')),nodeModules,prunedTypeDeclarations},
  files:fileEntries,
  scan:{scanned:scan.scanned,findings:0},
 };
 writeFileSync(join(stage,'release-manifest.json'),JSON.stringify(manifest,null,2)+'\n');
 writeFileSync(join(stage,'SHA256SUMS'),fileEntries.map(entry=>entry.sha256+'  '+entry.path+'\n').join(''));

 console.log(JSON.stringify({ok:true,directory:stage,name,files:fileEntries.length}));
}

const isMain=process.argv[1]!==undefined&&resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(isMain){
 try{
  main();
 }catch(error){
  const code=error instanceof ReleaseError?error.code:'RELEASE_FAILED';
  console.error('Сборка комплекта остановлена: '+code+'.');
  process.exitCode=1;
 }
}
