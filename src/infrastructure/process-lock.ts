import {openSync,writeFileSync,fsyncSync,closeSync,readFileSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
interface Owner {version:1;pid:number;processStart:string;nonce:string}
/** Liveness and start identity of a pid: start is null when no such process runs and throws OWNER_UNCERTAIN when it cannot tell. Injectable for deterministic tests. */
export interface OwnerProbe {alive(pid:number):boolean;start(pid:number):string|null}
export type PowerShellRun=(pid:number)=>{error?:Error;status:number|null;stdout:string};
const uncertain=()=>new Error('OWNER_UNCERTAIN'),digits=/^[0-9]+$/;
// A cold PowerShell under heavy load was measured at up to 16 s, so each attempt gets 30 s and one bounded retry before failing closed.
const powerShell:PowerShellRun=pid=>spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`$p=Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if($null -eq $p){'DEAD'}else{try{$p.StartTime.ToUniversalTime().Ticks.ToString()}catch{'UNCERTAIN'}}`],{encoding:'utf8',windowsHide:true,timeout:30000});
export function windowsStart(pid:number,run:PowerShellRun=powerShell,attempts=2):string|null {for(let i=0;i<attempts;i++){const r=run(pid);if(r.error||r.status!==0)continue;const text=(r.stdout??'').trim();if(text==='DEAD')return null;if(digits.test(text))return text;}throw uncertain();}
function linuxStart(pid:number):string|null {
 try{const stat=readFileSync('/proc/'+pid+'/stat','utf8');return stat.slice(stat.lastIndexOf(')')+2).split(' ')[19]!;}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw uncertain();try{process.kill(pid,0);throw uncertain();}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')return null;throw uncertain();}}
}
// kill(pid,0) is a free liveness check (ESRCH: no such process, EPERM: alive), so the common dead-owner restart never spawns a probe.
export const systemProbe:OwnerProbe={alive:pid=>{try{process.kill(pid,0);return true;}catch(e){const code=(e as NodeJS.ErrnoException).code;if(code==='ESRCH')return false;if(code==='EPERM')return true;throw uncertain();}},start:pid=>process.platform==='win32'?windowsStart(pid):linuxStart(pid)};
// A process start never changes, so each probe reads this process identity once.
const ownStart=new WeakMap<OwnerProbe,string>();
// The recorded pid+start identity is gone when the pid is free or now belongs to a process with another well-formed start (pid reuse); this process's own pid is compared with its cached start without a probe, and a malformed record or answer stays uncertain.
function ownerGone(old:Owner,probe:OwnerProbe,own:string):boolean {if(!probe.alive(old.pid))return true;const now=old.pid===process.pid?own:probe.start(old.pid);if(now===null)return true;if(!digits.test(now))throw uncertain();if(now===old.processStart)return false;if(digits.test(old.processStart))return true;throw uncertain();}
export function acquireProcessLock(dataDir:string,probe:OwnerProbe=systemProbe):()=>void {
 // A separate OS-backed SQLite lock serializes marker reclaim and remains held for this process lifetime.
 const mutex=new DatabaseSync(join(dataDir,'ownership.sqlite'));
 try{mutex.exec('PRAGMA busy_timeout=1; BEGIN EXCLUSIVE;');}catch{mutex.close();throw new Error('OWNER_LIVE');}
 const releaseMutex=()=>{try{mutex.exec('ROLLBACK');}finally{mutex.close();}};
 try{
 const file=join(dataDir,'owner.lock');let start=ownStart.get(probe);if(start===undefined){const read=probe.start(process.pid);if(!read||!digits.test(read))throw uncertain();ownStart.set(probe,start=read);}
 const owner:Owner={version:1,pid:process.pid,processStart:start,nonce:randomUUID()};const text=JSON.stringify(owner);
 for(let attempt=0;attempt<3;attempt++){
 let fd:number;try{fd=openSync(file,'wx',0o600);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw uncertain();
 let original:string,old:Owner;try{original=readFileSync(file,'utf8');old=JSON.parse(original) as Owner;if(old.version!==1||!Number.isSafeInteger(old.pid)||old.pid<=0||old.pid>2147483647||typeof old.processStart!=='string'||typeof old.nonce!=='string')throw 0;}catch{throw uncertain();}
 if(!ownerGone(old,probe,start))throw new Error('OWNER_LIVE');
 // Recheck the recorded identity and the exact unchanged record before proven-stale cleanup.
 if(!ownerGone(old,probe,start)||readFileSync(file,'utf8')!==original)throw uncertain();unlinkSync(file);continue;
 }
 try{writeFileSync(fd,text);fsyncSync(fd);}finally{closeSync(fd);}
 let released=false;return ()=>{if(released)return;released=true;try{if(readFileSync(file,'utf8')===text)unlinkSync(file);}catch{}finally{releaseMutex();}};
 }
 throw uncertain();
 }catch(error){releaseMutex();throw error;}
}
