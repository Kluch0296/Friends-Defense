// Host preflight: node, SQLite, ICU, release bundle and supervisor facts. Prints one JSON receipt line; exit 1 when not ok.
// Usage: node dist/tools/preflight.mjs [--host-label=LABEL] [--out=FILE]
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {existsSync,mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync,backup} from 'node:sqlite';
import {ToolError,bundleRoot,checkHostLabel,emitReceipt,hostInfo,outputFile,parseArgs} from './lib.mjs';

const root=bundleRoot();

function nodeSatisfies(){
 const [major,minor,patch]=process.versions.node.split('.').map(Number);
 return major===24&&(minor>18||(minor===18&&patch>=1));
}

// WAL mode, a table write and a checked online backup, all inside a temporary directory that is removed afterwards.
async function sqliteProbe(){
 const dir=mkdtempSync(join(tmpdir(),'fd-preflight-'));
 let db;let copy;
 try{
  db=new DatabaseSync(join(dir,'probe.sqlite'));
  const wal=String(db.prepare('PRAGMA journal_mode=WAL').get().journal_mode).toLowerCase()==='wal';
  db.exec('CREATE TABLE probe(value INTEGER); INSERT INTO probe VALUES (1);');
  const version=String(db.prepare('select sqlite_version() as v').get().v);
  await backup(db,join(dir,'copy.sqlite'));
  copy=new DatabaseSync(join(dir,'copy.sqlite'),{readOnly:true});
  const backupIntegrity=copy.prepare('PRAGMA integrity_check').get().integrity_check==='ok';
  return {version,wal,backupIntegrity};
 }finally{
  copy?.close();db?.close();
  rmSync(dir,{recursive:true,force:true});
 }
}

function resolvesFrom(require,name){
 try{require.resolve(name);return true;}catch{return false;}
}

function countNativeAddons(directory){
 if(!existsSync(directory))return 0;
 let count=0;
 for(const entry of readdirSync(directory,{withFileTypes:true})){
  const path=join(directory,entry.name);
  if(entry.isSymbolicLink())continue;
  if(entry.isDirectory())count+=countNativeAddons(path);
  else if(entry.isFile()&&entry.name.endsWith('.node'))count++;
 }
 return count;
}

function bundleProbe(){
 const require=createRequire(join(root,'package.json'));
 const prodDeps={'discord.js':resolvesFrom(require,'discord.js'),ws:resolvesFrom(require,'ws')};
 if(!existsSync(join(root,'release-manifest.json')))return {mode:'repo',verifyRelease:null,prodDeps,devDepsAbsent:null,nativeAddons:null};
 const verified=spawnSync(process.execPath,[join(root,'dist','ops.js'),'verify-release'],{cwd:root,encoding:'utf8',windowsHide:true,timeout:120000});
 let verifyRelease='ok';
 if(verified.status!==0){const match=/Операция остановлена: ([A-Z_]+)\./.exec(verified.stderr??'');verifyRelease=match?match[1]:'UNKNOWN';}
 const devDepsAbsent=!existsSync(join(root,'node_modules','esbuild'))&&!existsSync(join(root,'node_modules','typescript'));
 return {mode:'bundle',verifyRelease,prodDeps,devDepsAbsent,nativeAddons:countNativeAddons(join(root,'node_modules'))};
}

function supervisorProbe(){
 if(process.platform!=='linux')return null;
 let pid1=null;
 try{pid1=readFileSync('/proc/1/comm','utf8').trim();}catch{}
 const systemctl=spawnSync('systemctl',['--version'],{encoding:'utf8',windowsHide:true});
 const systemd=systemctl.status===0?String(systemctl.stdout).split('\n')[0].trim():null;
 const user=spawnSync('systemctl',['--user','is-system-running'],{encoding:'utf8',windowsHide:true});
 const userManager=user.stdout?String(user.stdout).trim()||null:null;
 return {pid1,systemd,cgroup2:existsSync('/sys/fs/cgroup/cgroup.controllers'),userManager};
}

async function main(argv){
 const args=parseArgs(argv,{'host-label':'value',out:'value'});
 const label=checkHostLabel(args['host-label'],'unlabeled');
 const outFile=args.out===undefined?null:outputFile(args.out);
 const sqlite=await sqliteProbe();
 const bundle=bundleProbe();
 const icu={cyrillicLower:'ЁЖ'.toLowerCase()==='ёж',nfc:'Ё'.normalize('NFC')==='Ё',ruNumber:new Intl.NumberFormat('ru-RU').format(1234.5)};
 const node={version:process.version,satisfies:nodeSatisfies()};
 const receipt={
  format:1,tool:'preflight',createdAtUtc:new Date().toISOString(),
  host:hostInfo(label),
  node,
  sqlite:{version:sqlite.version,wal:sqlite.wal,backupIntegrity:sqlite.backupIntegrity},
  icu,
  bundle,
  supervisor:supervisorProbe(),
  ok:false,
 };
 receipt.ok=node.satisfies&&sqlite.wal&&sqlite.backupIntegrity&&icu.cyrillicLower&&icu.nfc&&(bundle.mode==='repo'||(bundle.verifyRelease==='ok'&&bundle.devDepsAbsent===true&&bundle.nativeAddons===0&&Object.values(bundle.prodDeps).every(Boolean)));
 emitReceipt(outFile,receipt,{guard:{paths:[root]},minimal:{format:1,tool:'preflight',completed:false,interrupted:'RECEIPT_LEAK',ok:false},stdout:true});
 return receipt.ok?0:1;
}

main(process.argv.slice(2)).then(code=>{process.exitCode=code;},error=>{
 const code=error instanceof ToolError?error.code:'OPERATION_FAILED';
 process.stderr.write('Операция остановлена: '+code+'.\n');
 process.exitCode=1;
});
