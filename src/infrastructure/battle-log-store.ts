import {DatabaseSync} from 'node:sqlite';
import {chmodSync} from 'node:fs';
import {BATTLE_LOG_RETENTION_MS,BATTLE_LOG_VERSION} from '../application/battle-log.js';
import type {BattleLog,BattleLogPort} from '../application/battle-log.js';
// Separate file (battle-logs.sqlite in DATA_DIR): the world database and its backups never see these rows.
const parseLog=(json:string):BattleLog|null=>{try{const value=JSON.parse(json) as BattleLog|null;return value&&typeof value==='object'&&value.version===BATTLE_LOG_VERSION?value:null;}catch{return null;}};
export class BattleLogStore implements BattleLogPort {
 private db:DatabaseSync;private closed=false;
 constructor(file:string,private readonly now:()=>number=Date.now){
  this.db=new DatabaseSync(file);
  try{
   this.db.exec('CREATE TABLE IF NOT EXISTS battles(waveId TEXT PRIMARY KEY, runId TEXT NOT NULL, wave INTEGER NOT NULL, outcome TEXT, testMode INTEGER NOT NULL, complete INTEGER NOT NULL, startedWallMs INTEGER NOT NULL, endedWallMs INTEGER, updatedWallMs INTEGER NOT NULL, json TEXT NOT NULL) STRICT; CREATE INDEX IF NOT EXISTS battles_startedWallMs ON battles(startedWallMs); PRAGMA user_version=1;');
   if(process.platform!=='win32')chmodSync(file,0o600);
   this.prune();
  }catch(error){this.db.close();throw error;}
 }
 save(log:BattleLog):void{
  this.db.prepare('INSERT OR REPLACE INTO battles(waveId,runId,wave,outcome,testMode,complete,startedWallMs,endedWallMs,updatedWallMs,json) VALUES(?,?,?,?,?,?,?,?,?,?)').run(log.waveId,log.runId,log.wave,log.outcome,log.testMode?1:0,log.complete?1:0,log.startedWallMs,log.endedWallMs,log.updatedWallMs,JSON.stringify(log));
  this.prune();
 }
 // Rows whose last activity is older than the retention window (14 days). Returns the number of deleted rows.
 prune():number{return Number(this.db.prepare('DELETE FROM battles WHERE COALESCE(endedWallMs,updatedWallMs)<?').run(this.now()-BATTLE_LOG_RETENTION_MS).changes);}
 list(limit=200):{waveId:string;runId:string;wave:number;outcome:string|null;startedWallMs:number;endedWallMs:number|null;testMode:boolean;complete:boolean}[]{
  const rows=this.db.prepare('SELECT waveId,runId,wave,outcome,startedWallMs,endedWallMs,testMode,complete FROM battles ORDER BY startedWallMs DESC LIMIT ?').all(Math.max(1,Math.trunc(limit))) as {waveId:string;runId:string;wave:number;outcome:string|null;startedWallMs:number;endedWallMs:number|null;testMode:number;complete:number}[];
  return rows.map(r=>({waveId:r.waveId,runId:r.runId,wave:r.wave,outcome:r.outcome,startedWallMs:r.startedWallMs,endedWallMs:r.endedWallMs,testMode:r.testMode===1,complete:r.complete===1}));
 }
 get(waveId:string):BattleLog|null{const row=this.db.prepare('SELECT json FROM battles WHERE waveId=?').get(waveId) as {json:string}|undefined;return row?parseLog(row.json):null;}
 latestOpen():BattleLog|null{const row=this.db.prepare('SELECT json FROM battles WHERE endedWallMs IS NULL ORDER BY startedWallMs DESC LIMIT 1').get() as {json:string}|undefined;return row?parseLog(row.json):null;}
 close():void{if(this.closed)return;this.closed=true;this.db.close();}
}
