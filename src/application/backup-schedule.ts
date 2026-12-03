import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import type {GameEngine} from './engine.js';
import {backupEngine} from './backup-coordinator.js';
import {backupFileName,pruneOnlineBackups} from '../infrastructure/backup-files.js';

export const ONLINE_BACKUP_FIRST_DELAY_MS=3_600_000,ONLINE_BACKUP_INTERVAL_MS=86_400_000;
export interface TimerPort {set(fn:()=>void,ms:number):unknown;clear(handle:unknown):void}
export type ScheduleResult={ok:true;file:string;revision:number;pruned:number|null}|{ok:false;code:string};

// Online backups keep the newest three online copies (8.3a, U2); offline copies are never touched. Runs never overlap: the next timer is armed only after the current run reports.
export function startBackupSchedule(o:{engine:GameEngine;directory:string;wallNow:()=>number;timers:TimerPort;onResult:(r:ScheduleResult)=>void;firstDelayMs?:number;intervalMs?:number}):{stop():void} {
 const intervalMs=o.intervalMs??ONLINE_BACKUP_INTERVAL_MS;
 let stopped=false;let handle:unknown;let armed=false;
 const arm=(ms:number):void=>{
  if(stopped)return;
  armed=true;
  handle=o.timers.set(()=>{armed=false;handle=undefined;void run();},ms);
 };
 const run=async():Promise<void>=>{
  if(stopped)return;
  let outcome:ScheduleResult;
  try{
   mkdirSync(o.directory,{recursive:true,mode:0o700});
   const file=backupFileName(o.wallNow(),'online');
   const result=await backupEngine(o.engine,join(o.directory,file));
   // Pruning failure is reported separately; the new copy is already verified and kept.
   let pruned:number|null;
   try{pruned=pruneOnlineBackups(o.directory).length;}catch{pruned=null;}
   outcome={ok:true,file,revision:result.revision,pruned};
  }catch(error){
   const message=error instanceof Error?error.message:'';
   outcome={ok:false,code:/^[A-Z_]{3,40}$/.test(message)?message:'BACKUP_FAILED'};
  }
  // A throwing observer must not reject the timer callback or stop the schedule.
  try{o.onResult(outcome);}
  catch{/* observer failure is ignored; the next run is still armed */}
  finally{if(!stopped)arm(intervalMs);}
 };
 arm(o.firstDelayMs??ONLINE_BACKUP_FIRST_DELAY_MS);
 return {
  stop():void{
   if(stopped)return;
   stopped=true;
   if(armed&&handle!==undefined)o.timers.clear(handle);
   armed=false;handle=undefined;
  },
 };
}
