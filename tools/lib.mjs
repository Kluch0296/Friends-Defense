// Shared helpers for operator tools. Imports only node:* built-ins; works from dist/tools inside a release bundle and from tools/ in the repository.
import {spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {basename,dirname,join,resolve} from 'node:path';
import {chmodSync,existsSync,lstatSync,mkdirSync,readdirSync,readFileSync,realpathSync,statSync,writeFileSync} from 'node:fs';
import {Socket,createServer} from 'node:net';
import {cpus,homedir,hostname,totalmem} from 'node:os';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {DatabaseSync} from 'node:sqlite';

const FETCH_TIMEOUT_MS=5000;
const timeoutSignal=()=>AbortSignal.timeout(FETCH_TIMEOUT_MS);
const isWindows=process.platform==='win32';

export function bundleRoot(){return fileURLToPath(new URL('../..',import.meta.url));}

export class ToolError extends Error {constructor(code){super(code);this.code=code;}}

// spec maps option name to 'value' (--name=VALUE) or 'flag' (--name). Anything else is USAGE.
export function parseArgs(argv,spec){
 const out={};
 for(const arg of argv){
  const match=/^--([a-z-]+)(?:=(.*))?$/.exec(arg);
  if(!match)throw new ToolError('USAGE');
  const name=match[1];const value=match[2];
  if(!Object.hasOwn(spec,name)||Object.hasOwn(out,name))throw new ToolError('USAGE');
  if(spec[name]==='flag'){if(value!==undefined)throw new ToolError('USAGE');out[name]=true;}
  else{if(!value)throw new ToolError('USAGE');out[name]=value;}
 }
 return out;
}

const forbiddenWork=/(^|\/)(var\/lib|etc)\/friends-defense(\/|$)/;
const workMarker='.fd-tool-work';
const forbiddenPath=path=>forbiddenWork.test(path.replaceAll('\\','/'));
const entryExists=path=>{try{lstatSync(path);return true;}catch{return false;}};

// Absolute path with symlinks resolved for its nearest existing ancestor. Install locations are refused, also when reached through a link.
export function resolveGuarded(path){
 const abs=resolve(path);
 let base=abs;const tail=[];
 while(!existsSync(base)){const parent=dirname(base);if(parent===base)break;tail.unshift(basename(base));base=parent;}
 const real=join(realpathSync(base),...tail);
 if(forbiddenPath(abs)||forbiddenPath(real))throw new ToolError('WORK_PATH_FORBIDDEN');
 return real;
}

export function prepareWork(dir){
 const p=resolveGuarded(dir);
 if(existsSync(p)){
  if(!statSync(p).isDirectory())throw new ToolError('WORK_DIR_NOT_EMPTY');
  if(readdirSync(p).length>0&&!existsSync(join(p,workMarker)))throw new ToolError('WORK_DIR_NOT_EMPTY');
 }else mkdirSync(p,{recursive:true,mode:0o700});
 if(!isWindows)chmodSync(p,0o700);
 if(!existsSync(join(p,workMarker)))writeFileSync(join(p,workMarker),'friends-defense tool work\n',{flag:'wx',mode:0o600});
 return p;
}

// Output file of a receipt or samples: install locations are refused, an existing entry (also a dangling link) is OUT_EXISTS, the parent directory must already exist.
export function outputFile(path){
 const file=resolveGuarded(path);
 if(entryExists(file))throw new ToolError('OUT_EXISTS');
 if(!existsSync(dirname(file)))throw new ToolError('OUT_DIR_MISSING');
 return file;
}

// Host labels are short lowercase names: no dots, no addresses, no host names with suffixes.
export function checkHostLabel(value,fallback){
 const label=value??fallback;
 if(!/^[a-z0-9-]{1,32}$/.test(label))throw new ToolError('USAGE');
 return label;
}

// Synthetic environment file for a local fixture. The admin token is generated here and never printed.
export function writeSyntheticEnv(file,{dataDir,port,host='127.0.0.1',origin}){
 const adminToken=randomBytes(24).toString('hex');
 const lines=['# synthetic fixture, not a secret','DISCORD_TOKEN=','ADMIN_TOKEN='+adminToken,'HOST='+host,'PORT='+port,'DATA_DIR='+JSON.stringify(dataDir),'PUBLIC_ORIGIN='+(origin??'http://127.0.0.1:'+port),'COOKIE_SECURE=false'];
 writeFileSync(file,lines.join('\n')+'\n',{flag:'wx',mode:0o600});
 return {file,adminToken};
}

export function writeSyntheticAccess(file){writeFileSync(file,'{"allowedUserIds":[]}\n',{flag:'wx',mode:0o600});}

export async function freePort(){
 const server=createServer();
 await new Promise((resolveListen,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolveListen);});
 const p=server.address().port;
 await new Promise(resolveClose=>server.close(resolveClose));
 return p;
}

// Refuses an explicit port that another process already holds, before the tool starts its own server on it.
export async function assertPortFree(port){
 const server=createServer();
 try{await new Promise((resolveListen,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolveListen);});}
 catch{throw new ToolError('PORT_IN_USE');}
 finally{await new Promise(resolveClose=>server.close(()=>resolveClose()));}
}

// Same address rule as src/adapters/simulator.ts simulatorAddress.
export function simulatorPath(dataDir){
 if(isWindows)return '\\\\.\\pipe\\friends-defense-'+createHash('sha256').update(dataDir).digest('hex').slice(0,24);
 const p=join(dataDir,'simulator.sock');
 if(Buffer.byteLength(p)>100)throw new ToolError('WORK_PATH_TOO_LONG');
 return p;
}

const METRIC_PREFIX='Метрики: ';

// Starts dist/main.js of a bundle. Each complete output line gets the time it arrived; metric lines are parsed when they arrive.
export function startServer({bundle,envFile,accessFile,trusted=true,cwd}){
 const args=[join(bundle,'dist','main.js'),'--config-env='+envFile,'--discord-access-file='+accessFile,...(trusted?['--trusted-simulator']:[])];
 const child=spawn(process.execPath,args,{cwd,env:{...process.env,DISCORD_TOKEN:'inherited-sentinel-not-a-token'},windowsHide:true});
 const records=[];const metricRecords=[];
 // Each stream keeps its own partial line; only lines ended by a newline are recorded.
 const feed=()=>{
  let pending='';
  return chunk=>{
   pending+=chunk;
   let end=pending.indexOf('\n');
   while(end>=0){
    const line=pending.slice(0,end).replace(/\r$/,'');
    pending=pending.slice(end+1);
    const t=performance.now();
    if(line!=='')records.push(line);
    if(line.startsWith(METRIC_PREFIX)){try{metricRecords.push({window:JSON.parse(line.slice(METRIC_PREFIX.length)),t});}catch{}}
    end=pending.indexOf('\n');
   }
  };
 };
 child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
 child.stdout.on('data',feed());child.stderr.on('data',feed());
 const started=performance.now();
 const exited=new Promise(resolveExit=>{child.once('exit',(code,signal)=>resolveExit({code,signal,wallMs:performance.now()-started}));});
 const lines=()=>records.slice();
 const metricRecordsOf=()=>metricRecords;
 const metrics=()=>metricRecords.map(record=>record.window);
 return {child,pid:child.pid,lines,metrics,metricRecords:metricRecordsOf,exited};
}

// Polls /api/health until ready. Fails fast with SERVER_EXITED when the process has ended.
export async function waitHealth(url,timeoutMs,server){
 const deadline=Date.now()+timeoutMs;
 while(Date.now()<deadline){
  if(server&&(server.child.exitCode!==null||server.child.signalCode!==null))throw new ToolError('SERVER_EXITED');
  try{const response=await fetch(url+'/api/health',{signal:timeoutSignal()});const health=await response.json();if(health.ready===true)return health;}catch{}
  await new Promise(resolveWait=>setTimeout(resolveWait,100));
 }
 throw new ToolError('SERVER_NOT_READY');
}

// One JSON line in, one JSON line out, over the local simulator channel. ms runs from connect to the first reply line.
export function simulate(dataDir,token,{actor='tool_actor',receipt,command,displayName}={}){
 return new Promise(resolveSim=>{
  let settled=false,buffer='',connectedAt=null;
  const socket=new Socket();
  socket.setEncoding('utf8');
  const finish=value=>{
   if(settled)return;settled=true;socket.destroy();
   resolveSim({...value,ms:connectedAt===null?null:performance.now()-connectedAt});
  };
  socket.setTimeout(10000,()=>finish({error:'TIMEOUT'}));
  socket.on('connect',()=>{
   connectedAt=performance.now();
   socket.write(JSON.stringify({token,actor,receipt,command,...(displayName!==undefined?{displayName}:{})})+'\n');
  });
  socket.on('data',chunk=>{
   buffer+=chunk;const end=buffer.indexOf('\n');if(end<0)return;
   try{finish({reply:JSON.parse(buffer.slice(0,end))});}catch{finish({error:'INVALID_REPLY'});}
  });
  socket.on('error',()=>finish({error:'CLOSED'}));
  socket.on('close',()=>finish({error:'CLOSED'}));
  socket.connect(simulatorPath(dataDir));
 });
}

// Admin session over HTTP: login with the token, then command and snapshot calls with cookie and CSRF header.
export async function adminSession(origin,token){
 const login=await fetch(origin+'/api/admin/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Connection:'close'},body:JSON.stringify({token}),signal:timeoutSignal()});
 if(login.status!==200)throw new ToolError('ADMIN_LOGIN_FAILED');
 const body=await login.json();
 const cookie=login.headers.get('set-cookie')?.split(';')[0];
 if(!cookie||typeof body.csrfToken!=='string')throw new ToolError('ADMIN_LOGIN_FAILED');
 let serial=0;
 return {
  csrfToken:body.csrfToken,
  async command(operation,expected){
   const requestId='tool-'+(++serial)+'-'+randomBytes(6).toString('hex');
   const response=await fetch(origin+'/api/admin/command',{method:'POST',headers:{Origin:origin,Cookie:cookie,'X-CSRF-Token':body.csrfToken,'Content-Type':'application/json',Connection:'close'},body:JSON.stringify({requestId,operation,expected}),signal:timeoutSignal()});
   return {status:response.status,body:await response.json()};
  },
  async snapshot(){
   const response=await fetch(origin+'/api/admin/snapshot',{headers:{Cookie:cookie,Connection:'close'},signal:timeoutSignal()});
   return {status:response.status,body:await response.json()};
  },
 };
}

// Linux process figures from /proc; null elsewhere or when unreadable.
export function procStats(pid){
 if(process.platform!=='linux')return null;
 try{
  const status=readFileSync('/proc/'+pid+'/status','utf8');
  const kib=name=>{const m=new RegExp('^'+name+':\\s+(\\d+)','m').exec(status);return m?Number(m[1])*1024:null;};
  const threads=/^Threads:\s+(\d+)/m.exec(status);
  let writeBytes=null;
  try{const io=/^write_bytes:\s+(\d+)/m.exec(readFileSync('/proc/'+pid+'/io','utf8'));writeBytes=io?Number(io[1]):null;}catch{}
  return {rssBytes:kib('VmRSS'),hwmBytes:kib('VmHWM'),threads:threads?Number(threads[1]):null,fds:readdirSync('/proc/'+pid+'/fd').length,writeBytes};
 }catch{return null;}
}

// Host description for receipts. Contains no hostname, user name or home path.
export function hostInfo(label){
 const header=process.report.getReport().header;
 const libc=process.platform==='linux'?(header.glibcVersionRuntime?'glibc':'musl'):'n/a';
 const memory=new DatabaseSync(':memory:');
 let sqlite;try{sqlite=String(memory.prepare('select sqlite_version() as v').get().v);}finally{memory.close();}
 const cpu=cpus();
 return {label,platform:process.platform,arch:process.arch,libc,cpuModel:cpu[0]?.model??null,cpuCount:cpu.length,totalMemBytes:totalmem(),node:process.version,sqlite,execPath:process.execPath==='/usr/bin/node'?'usr-bin-node':'other'};
}

// Name and build checksum of the release bundle, read from release-manifest.json in its directory.
export function releaseInfo(bundle){
 try{
  const manifest=JSON.parse(readFileSync(join(bundle,'release-manifest.json'),'utf8'));
  return {name:manifest.name??null,buildChecksum:manifest.buildChecksum??null};
 }catch{return {name:null,buildChecksum:null};}
}

// Fails when any string value contains a secret, a given path, the home directory or the host name.
export function assertNoLeak(value,{secrets=[],paths=[]}={}){
 const host=hostname();
 const needles=[...secrets,...paths,homedir(),...(host.length>=3?[host]:[])].filter(s=>typeof s==='string'&&s.length>0);
 const walk=item=>{
  if(typeof item==='string'){if(needles.some(needle=>item.includes(needle)))throw new ToolError('RECEIPT_LEAK');return;}
  if(Array.isArray(item))item.forEach(walk);
  else if(item!==null&&typeof item==='object')Object.values(item).forEach(walk);
 };
 walk(value);
}

// Checks a receipt for leaks, writes it to the file when one is given and prints it when stdout is set. A leak writes only the minimal receipt, then fails with RECEIPT_LEAK.
export function emitReceipt(file,value,{guard={},minimal,stdout=false}={}){
 try{assertNoLeak(value,guard);}
 catch(error){
  if(file)writeFileSync(file,JSON.stringify(minimal,null,2)+'\n',{flag:'wx',mode:0o600});
  throw error;
 }
 if(file)writeFileSync(file,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
 if(stdout)process.stdout.write(JSON.stringify(value)+'\n');
}
