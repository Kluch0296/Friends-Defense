import {DatabaseSync} from 'node:sqlite';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';

const original=DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec=function(...args){
 const result=original.apply(this,args);
 if(String(args[0]).trim().toUpperCase()!=='COMMIT')return result;
 const receiptPath=process.env.FD_T0_RECEIPT_OUT,dbPath=process.env.FD_T0_DB_FILE;
 if(!receiptPath||!dbPath||existsSync(receiptPath))return result;
 try{
  const main=this.prepare('PRAGMA database_list').all().find(row=>row.name==='main')?.file;
  if(!main||resolve(main)!==resolve(dbPath))return result;
  const row=this.prepare('SELECT revision,json FROM world WHERE id=1').get();if(!row)return result;
  const world=JSON.parse(row.json);
  if(world.phase!=='hero-defense'||!world.tdOutcome?.pendingHDResolution||world.gameMs!==world.phaseStartedGameMs)return result;
  const receipt={tag:'production entry + read-only SQLite commit observer',database:resolve(main),revision:row.revision,gameMs:world.gameMs,runId:world.runId,waveId:world.waveId,handoffEventId:world.tdOutcome.transitionId,world,observerSha256:createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex')};
  writeFileSync(receiptPath,JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
 }catch(error){try{writeFileSync(process.env.FD_T0_RECEIPT_ERROR??receiptPath+'.error',String(error?.stack??error)+'\n',{flag:'wx'});}catch{}}
 return result;
};

