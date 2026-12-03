import {DatabaseSync,backup} from 'node:sqlite';
import {chmodSync,copyFileSync,createReadStream,existsSync,linkSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {createHash,randomBytes} from 'node:crypto';
import {dirname,join} from 'node:path';
import {SCHEMA_VERSION,databaseIntact,validateSchema} from './migrations.js';
import {SQLiteStore,auditValid,readStoredSnapshot} from './sqlite-store.js';
import type {IdentityLink} from '../application/store-port.js';
import type {GameConfig} from '../domain/config.js';
import {acquireProcessLock} from './process-lock.js';
import {restoreWorld} from '../domain/state.js';

export type OpsErrorCode='NO_WORLD'|'SCHEMA_NEWER'|'SCHEMA_OLDER'|'INVALID_SCHEMA'|'INTEGRITY_FAILED'|'BACKUP_EXISTS'|'BACKUP_METADATA_INVALID'|'BACKUP_CHECKSUM_MISMATCH'|'BACKUP_SCHEMA_NEWER'|'BACKUP_INVALID'|'BACKUP_BUILD_MISMATCH'|'BACKUP_CONFIG_MISMATCH'|'RESTORE_FAILED'|'RESTORE_ROLLBACK_INCOMPLETE'|'SAVE_NOT_FOUND'|'SAVE_INVALID'|'SAVE_UNLOADABLE';
// detail: an operator path printed on a line of its own (8.3b D7: the replaced-* directory of an incomplete rollback).
export class OpsError extends Error {constructor(public readonly code:OpsErrorCode,public readonly detail?:string){super(code);}}
// The CLI failure text: the first line 'Операция остановлена: CODE.' keeps its format; the hint and the detail follow on lines of their own.
export function opsFailureText(code:string,hint?:string,detail?:string):string {return 'Операция остановлена: '+code+'.\n'+(hint?hint+'\n':'')+(detail?detail+'\n':'');}
export interface BackupIdentity {appVersion:string;buildChecksum:string|null;configChecksum:string|null}
export interface BackupMetadata {format:1;kind:'online'|'offline';schemaVersion:number;revision:number;integrity:'ok';createdWallMs:number;createdAtUtc:string;appVersion:string;databaseChecksum:string;configChecksum:string|null;buildChecksum:string|null}
export interface BackupSummary {metadata:BackupMetadata;players:number;items:number;identities:number;receipts:number;custody:number;cycleSaves:number}

const metadataKeys=['format','kind','schemaVersion','revision','integrity','createdWallMs','createdAtUtc','appVersion','databaseChecksum','configChecksum','buildChecksum'];
const hex64=/^[0-9a-f]{64}$/;
const isCount=(value:unknown):value is number=>Number.isSafeInteger(value)&&(value as number)>=0;
const utcStamp=(wallMs:number):string=>new Date(wallMs).toISOString().slice(0,19).replace(/[-:]/g,'')+'Z';

export function backupFileName(wallMs:number,kind:'online'|'offline'):string {return 'world-'+utcStamp(wallMs)+'-'+kind+'.sqlite';}
export function sha256File(file:string):string {return createHash('sha256').update(readFileSync(file)).digest('hex');}
// The same digest read in chunks, without holding the file in memory (copies of the live database).
const sha256FileStream=(file:string):Promise<string>=>new Promise((ok,fail)=>{const hash=createHash('sha256');createReadStream(file).on('data',chunk=>hash.update(chunk)).on('error',fail).on('end',()=>ok(hash.digest('hex')));});

export function writeBackupMetadata(databaseFile:string,metadata:BackupMetadata):void {
 writeFileSync(databaseFile+'.metadata.json',JSON.stringify(metadata)+'\n',{flag:'wx',mode:0o600});
}

export function readBackupMetadata(databaseFile:string):BackupMetadata {
 const invalid=()=>new OpsError('BACKUP_METADATA_INVALID');
 let value:unknown;
 try{value=JSON.parse(readFileSync(databaseFile+'.metadata.json','utf8'));}catch{throw invalid();}
 if(typeof value!=='object'||value===null||Array.isArray(value))throw invalid();
 const record=value as Record<string,unknown>;
 if(Object.keys(record).sort().join(',')!==[...metadataKeys].sort().join(','))throw invalid();
 const nullableHex=(v:unknown)=>v===null||(typeof v==='string'&&hex64.test(v));
 if(!isCount(record.createdWallMs)||record.createdWallMs>8.64e15)throw invalid();
 if(record.format!==1||(record.kind!=='online'&&record.kind!=='offline')||!Number.isSafeInteger(record.schemaVersion)||(record.schemaVersion as number)<1||!isCount(record.revision)||record.integrity!=='ok'||typeof record.createdAtUtc!=='string'||record.createdAtUtc!==new Date(record.createdWallMs).toISOString()||typeof record.appVersion!=='string'||record.appVersion.length<1||record.appVersion.length>64||typeof record.databaseChecksum!=='string'||!hex64.test(record.databaseChecksum)||!nullableHex(record.configChecksum)||!nullableHex(record.buildChecksum))throw invalid();
 return record as unknown as BackupMetadata;
}

function openSource(file:string):DatabaseSync {return new DatabaseSync(file,{readOnly:true});}
function userVersion(db:DatabaseSync):number {return Number((db.prepare('PRAGMA user_version').get() as {user_version:number}).user_version);}
function count(db:DatabaseSync,table:string):number {return Number((db.prepare('SELECT count(*) n FROM '+table).get() as {n:number}).n);}

// Publishes a fresh copy (online or offline): integrity and schema checks, mode 0600, a hard link to the destination (an existing
// destination is BACKUP_EXISTS), the streamed sha256 and the metadata file. Error messages are the codes (backup-schedule reports them).
export async function publishCheckedCopy(temporary:string,destination:string,o:{expectedVersion:number;kind:'online'|'offline';identity:BackupIdentity;now:()=>number}):Promise<BackupMetadata> {
 chmodSync(temporary,0o600);
 const copy=new DatabaseSync(temporary);
 let revision:number;
 try{
  if(!databaseIntact(copy))throw new OpsError('INTEGRITY_FAILED');
  let copyVersion:number;try{copyVersion=validateSchema(copy);}catch{throw new OpsError('INVALID_SCHEMA');}
  if(copyVersion!==o.expectedVersion)throw new OpsError('INVALID_SCHEMA');
  revision=Number((copy.prepare('SELECT revision FROM world WHERE id=1').get() as {revision:number}|undefined)?.revision??0);
 }finally{copy.close();}
 try{linkSync(temporary,destination);}catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')throw new OpsError('BACKUP_EXISTS');throw error;}
 const createdWallMs=o.now();
 const metadata:BackupMetadata={format:1,kind:o.kind,schemaVersion:o.expectedVersion,revision,integrity:'ok',createdWallMs,createdAtUtc:new Date(createdWallMs).toISOString(),appVersion:o.identity.appVersion,databaseChecksum:await sha256FileStream(destination),configChecksum:o.identity.configChecksum,buildChecksum:o.identity.buildChecksum};
 writeBackupMetadata(destination,metadata);
 return metadata;
}

// Copies the live database through node:sqlite backup() from a read-only connection; the source is never migrated or written.
export async function backupDatabaseFile(source:string,destination:string,identity:BackupIdentity,kind:'online'|'offline',now:()=>number=()=>Date.now()):Promise<BackupMetadata> {
 if(!existsSync(source))throw new OpsError('NO_WORLD');
 let live:DatabaseSync|undefined;let directory:string|undefined;
 try{
  live=openSource(source);live.exec('PRAGMA busy_timeout=1000');
  const version=userVersion(live);
  if(version===0)throw new OpsError('NO_WORLD');
  if(version>SCHEMA_VERSION)throw new OpsError('SCHEMA_NEWER');
  directory=mkdtempSync(join(dirname(destination),'.friends-defense-backup-'));
  const temporary=join(directory,'world.sqlite');
  await backup(live,temporary);
  live.close();live=undefined;
  return await publishCheckedCopy(temporary,destination,{expectedVersion:version,kind,identity,now});
 }finally{
  live?.close();
  if(directory!==undefined)rmSync(directory,{recursive:true,force:true});
 }
}

// Verifies a closed backup file on a throwaway copy; the original is never opened or changed.
export function verifyBackup(file:string,config?:GameConfig):BackupSummary {
 const metadata=readBackupMetadata(file);
 if(sha256File(file)!==metadata.databaseChecksum)throw new OpsError('BACKUP_CHECKSUM_MISMATCH');
 if(metadata.schemaVersion>SCHEMA_VERSION)throw new OpsError('BACKUP_SCHEMA_NEWER');
 const directory=mkdtempSync(join(dirname(file),'.friends-defense-verify-'));
 try{
  const copyFile=join(directory,'world.sqlite');
  copyFileSync(file,copyFile);
  let summary:BackupSummary;
  try{
   const copy=new DatabaseSync(copyFile);
   let counts:{identities:number;receipts:number;custody:number;cycleSaves:number};
   try{
    if(!databaseIntact(copy))throw 0;
    if(validateSchema(copy)!==metadata.schemaVersion)throw 0;
    const revision=Number((copy.prepare('SELECT revision FROM world WHERE id=1').get() as {revision:number}|undefined)?.revision??0);
    if(revision!==metadata.revision)throw 0;
    // Counts of the tables present in the copy's own schema version (cycle saves exist since schema 5).
    counts={identities:count(copy,'identities'),receipts:count(copy,'command_receipts'),custody:count(copy,'custody_events'),cycleSaves:metadata.schemaVersion>=5?count(copy,'cycle_saves'):0};
   }finally{copy.close();}
   const store=new SQLiteStore(copyFile,undefined,config);
   try{
    const loaded=store.load();
    summary={metadata,players:loaded.checkpoint?.world.players.length??0,items:loaded.checkpoint?.world.items.length??0,...counts};
   }finally{store.close();}
  }catch{throw new OpsError('BACKUP_INVALID');}
  if(sha256File(file)!==metadata.databaseChecksum)throw new OpsError('BACKUP_INVALID');
  return summary;
 }finally{
  rmSync(directory,{recursive:true,force:true});
 }
}

// Offline backup of the data directory under the process lock; refuses while the service owns the lock.
export async function backupDataDir(o:{dataDir:string;destinationDir:string;identity:BackupIdentity;now?:()=>number}):Promise<{file:string;summary:BackupSummary}> {
 const now=o.now??(()=>Date.now());
 const source=join(o.dataDir,'world.sqlite');
 if(!existsSync(source))throw new OpsError('NO_WORLD');
 const release=acquireProcessLock(o.dataDir);
 try{
  removeStaleTemporaries(o.dataDir);
  mkdirSync(o.destinationDir,{recursive:true,mode:0o700});
  const file=join(o.destinationDir,backupFileName(now(),'offline'));
  await backupDatabaseFile(source,file,o.identity,'offline',now);
  return {file,summary:verifyBackup(file)};
 }finally{
  release();
 }
}

// Offline restore under the process lock; earlier world files move aside into replaced-* and are never deleted.
// Failures (8.3b D7): a staged copy with another checksum is BACKUP_CHECKSUM_MISMATCH (nothing moved); a failed replacement whose
// moves all went back is RESTORE_FAILED; a move back that failed is RESTORE_ROLLBACK_INCOMPLETE with the replaced-* path as detail.
// rename is a test seam only (the CLI never passes it).
export function restoreBackup(o:{dataDir:string;backupFile:string;identity:{buildChecksum:string|null;configChecksum:string|null};allowBuildMismatch:boolean;config?:GameConfig;now?:()=>number;rename?:typeof renameSync}):{metadata:BackupMetadata;replacedDirectory:string|null} {
 const now=o.now??(()=>Date.now()),rename=o.rename??renameSync;
 mkdirSync(o.dataDir,{recursive:true,mode:0o700});
 const release=acquireProcessLock(o.dataDir);
 try{
  removeStaleTemporaries(o.dataDir);
  const {metadata}=verifyBackup(o.backupFile,o.config);
  if(!o.allowBuildMismatch){
   if(metadata.buildChecksum!==o.identity.buildChecksum)throw new OpsError('BACKUP_BUILD_MISMATCH');
   if(metadata.configChecksum!==o.identity.configChecksum)throw new OpsError('BACKUP_CONFIG_MISMATCH');
  }
  const present=['world.sqlite','world.sqlite-wal','world.sqlite-shm'].filter(name=>existsSync(join(o.dataDir,name)));
  let replacedDirectory:string|null=null;
  // The verified copy is staged in DATA_DIR before anything moves, so a copy or checksum failure leaves the existing world untouched.
  let temporary:string|undefined=join(o.dataDir,'.restore-'+randomBytes(3).toString('hex')+'.sqlite');
  try{
   copyFileSync(o.backupFile,temporary);
   chmodSync(temporary,0o600);
   if(sha256File(temporary)!==metadata.databaseChecksum)throw new OpsError('BACKUP_CHECKSUM_MISMATCH');
  }catch(error){
   rmSync(temporary,{force:true});
   throw error;
  }
  const moved:string[]=[];
  try{
   if(present.length){
    replacedDirectory=join(o.dataDir,'replaced-'+utcStamp(now())+'-'+randomBytes(3).toString('hex'));
    mkdirSync(replacedDirectory,{mode:0o700});
    for(const name of present){rename(join(o.dataDir,name),join(replacedDirectory,name));moved.push(name);}
   }
   rename(temporary,join(o.dataDir,'world.sqlite'));
   temporary=undefined;
  }catch{
   if(temporary!==undefined)rmSync(temporary,{force:true});
   // Rolls the moved files back from replaced-*; nothing is deleted. A file that cannot go back stays in replaced-*.
   let incomplete=false;
   if(replacedDirectory!==null)for(const name of moved.reverse()){try{rename(join(replacedDirectory,name),join(o.dataDir,name));}catch{incomplete=true;}}
   throw incomplete?new OpsError('RESTORE_ROLLBACK_INCOMPLETE',replacedDirectory!):new OpsError('RESTORE_FAILED');
  }
  return {metadata,replacedDirectory};
 }finally{
  release();
 }
}

// 8.3a (D9, U2): the service keeps the newest three online copies; offline copies are never removed here.
export const ONLINE_BACKUPS_KEPT=3;
export function pruneOnlineBackups(directory:string,keep:number=ONLINE_BACKUPS_KEPT):string[]{
 const names=readdirSync(directory).filter(n=>/^world-\d{8}T\d{6}Z-online\.sqlite$/.test(n)).sort();
 const remove=names.slice(0,Math.max(0,names.length-keep));
 for(const n of remove){rmSync(join(directory,n),{force:true});rmSync(join(directory,n+'.metadata.json'),{force:true});}
 return remove;
}

// Temporaries of interrupted backup, verify and restore operations; only entries older than minAgeMs are removed.
export function removeStaleTemporaries(dataDir:string,now:number=Date.now(),minAgeMs:number=600_000):number{
 let removed=0;
 for(const dir of [dataDir,join(dataDir,'backups')]){
  let entries;try{entries=readdirSync(dir,{withFileTypes:true});}catch{continue;}
  for(const e of entries){
   const temp=e.isDirectory()&&/^\.friends-defense-(backup|verify)-/.test(e.name)||e.isFile()&&dir===dataDir&&/^\.restore-[0-9a-f]{6}\.sqlite$/.test(e.name);
   if(!temp)continue;const full=join(dir,e.name);
   try{if(now-statSync(full).mtimeMs<minAgeMs)continue;rmSync(full,{recursive:true,force:true});removed++;}catch{}
  }
 }
 return removed;
}

// 8.3a: start-of-cycle saves (schema 5, table cycle_saves). Listing is read-only and takes no lock.
// restorable (8.3a R1, M1): every player of the save has an account link, in this database or in a replaced-* copy (see savedIdentities).
export interface CycleSaveInfo {seq:number;createdAtUtc:string;wave:number;gameMs:number;revision:number;bytes:number;restorable:boolean}
function checkCycleSchema(db:DatabaseSync):void{
 const version=userVersion(db);
 if(version===0)throw new OpsError('NO_WORLD');
 if(version>SCHEMA_VERSION)throw new OpsError('SCHEMA_NEWER');
 if(version<5)throw new OpsError('SCHEMA_OLDER');
}
// The account links the players of a save need (8.3a R1, M1). Normal play never removes a player, so a link is missing only after
// restore --save of an older save unlinked the later players; that restore kept the previous database, links included, in replaced-*.
// Missing links are taken from the newest replaced-*/world.sqlite that has them (read-only); players linked nowhere stay missing.
function savedIdentities(db:DatabaseSync,dataDir:string,playerIds:readonly string[]):{recovered:IdentityLink[];missing:string[]}{
 const linked=new Set((db.prepare('SELECT playerId FROM identities').all() as {playerId:string}[]).map(r=>r.playerId));
 let missing=playerIds.filter(id=>!linked.has(id));const recovered:IdentityLink[]=[];
 if(!missing.length)return {recovered,missing};
 let directories:string[]=[];try{directories=readdirSync(dataDir).filter(n=>n.startsWith('replaced-')).sort().reverse();}catch{}
 for(const name of directories){
  if(!missing.length)break;
  const file=join(dataDir,name,'world.sqlite');if(!existsSync(file))continue;
  let copy:DatabaseSync|undefined;
  try{
   copy=new DatabaseSync(file,{readOnly:true});const find=copy.prepare('SELECT provider,providerUserId,playerId FROM identities WHERE playerId=?');const still:string[]=[];
   for(const id of missing){const r=find.get(id) as {provider:unknown;providerUserId:unknown;playerId:unknown}|undefined;if(r&&(r.provider==='discord'||r.provider==='simulator')&&typeof r.providerUserId==='string'&&r.playerId===id)recovered.push({provider:r.provider,providerUserId:r.providerUserId,playerId:id});else still.push(id);}
   missing=still;
  }catch{}finally{copy?.close();}
 }
 return {recovered,missing};
}
const savePlayerIds=(db:DatabaseSync,seq:number):string[]=>(db.prepare("SELECT json_extract(p.value,'$.id') id FROM cycle_saves c, json_each(c.json,'$.players') p WHERE c.seq=?").all(seq) as {id:string}[]).map(r=>String(r.id));
export function listCycleSaves(dataDir:string):CycleSaveInfo[]{
 const file=join(dataDir,'world.sqlite');
 if(!existsSync(file))throw new OpsError('NO_WORLD');
 const db=new DatabaseSync(file,{readOnly:true});
 try{
  db.exec('PRAGMA busy_timeout=1000');
  checkCycleSchema(db);
  const rows=db.prepare('SELECT seq,createdWallMs,wave,gameMs,revision,length(CAST(json AS BLOB)) bytes FROM cycle_saves ORDER BY seq DESC').all() as {seq:number;createdWallMs:number;wave:number;gameMs:number;revision:number;bytes:number}[];
  return rows.map(r=>({seq:Number(r.seq),createdAtUtc:new Date(Number(r.createdWallMs)).toISOString(),wave:Number(r.wave),gameMs:Number(r.gameMs),revision:Number(r.revision),bytes:Number(r.bytes),restorable:savedIdentities(db,dataDir,savePlayerIds(db,Number(r.seq))).missing.length===0}));
 }finally{db.close();}
}

// Offline restore of a start-of-cycle save under the process lock. The current database is copied to replaced-*/ first and never deleted.
// Custody rows are cleared entirely: they are informational history, and a row written after the save (e.g. a lost tombstone) would block the restored item.
// 8.3a R1 (M1, MINOR-6): the save is checked against the game config of this build, missing account links are recovered from replaced-*
// (savedIdentities), and the restored database must pass the service's own open check (readStoredSnapshot) inside the transaction:
// a dry run before anything is copied, then the real run before COMMIT. A save that would leave an unloadable world is refused
// (SAVE_UNLOADABLE) and the database is not changed.
export function restoreCycleSave(o:{dataDir:string;seq:number;config?:GameConfig;now?:()=>number}):{seq:number;revision:number;wave:number;gameMs:number;replacedDirectory:string}{
 const now=o.now??(()=>Date.now());
 const source=join(o.dataDir,'world.sqlite');
 if(!existsSync(source))throw new OpsError('NO_WORLD');
 const release=acquireProcessLock(o.dataDir);
 try{
  removeStaleTemporaries(o.dataDir);
  const db=new DatabaseSync(source);
  try{
   db.exec('PRAGMA busy_timeout=1000');
   checkCycleSchema(db);
   const row=db.prepare('SELECT seq,wave,gameMs,sha256,json FROM cycle_saves WHERE seq=?').get(o.seq) as {seq:number;wave:number;gameMs:number;sha256:string;json:string}|undefined;
   if(!row)throw new OpsError('SAVE_NOT_FOUND');
   let world:ReturnType<typeof restoreWorld>;
   try{
    if(createHash('sha256').update(row.json).digest('hex')!==row.sha256)throw 0;
    world=restoreWorld(JSON.parse(row.json),o.config);
   }catch{throw new OpsError('SAVE_INVALID');}
   const {recovered,missing}=savedIdentities(db,o.dataDir,world.players.map(p=>p.id));
   if(missing.length)throw new OpsError('SAVE_UNLOADABLE');
   const players=JSON.stringify(world.players.map(p=>p.id));
   // Applies the restore inside one transaction and runs the open check; commits only when asked (the dry run rolls back).
   const run=(commit:boolean):number=>{
    db.exec('BEGIN IMMEDIATE');
    try{
     const current=Number((db.prepare('SELECT revision FROM world WHERE id=1').get() as {revision:number}).revision);
     const revision=current+1;
     db.prepare("INSERT INTO world(id,stateVersion,revision,savedWallMs,gameMs,json,kind,sha256) VALUES(1,1,?,?,?,?,'restore',?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,savedWallMs=excluded.savedWallMs,gameMs=excluded.gameMs,json=excluded.json,kind=excluded.kind,sha256=excluded.sha256").run(revision,world.lastObservedWallMs,world.gameMs,row.json,row.sha256);
     db.exec('DELETE FROM command_receipts');
     db.prepare('DELETE FROM identities WHERE playerId NOT IN (SELECT value FROM json_each(?))').run(players);
     const link=db.prepare('INSERT INTO identities VALUES(?,?,?)');for(const i of recovered)link.run(i.provider,i.providerUserId,i.playerId);
     db.exec('DELETE FROM custody_events');
     // The same rule as the load check: audit rows written after the save fail auditValid and would refuse the open. Older rows stay.
     const audit=db.prepare('SELECT rowid,eventId,requestId,json FROM admin_audit').all() as {rowid:number;eventId:string;requestId:string;json:string}[];
     for(const entry of audit){
      const e=JSON.parse(entry.json);
      if(!auditValid(e,world)||e.eventId!==entry.eventId||e.requestId!==entry.requestId)db.prepare('DELETE FROM admin_audit WHERE rowid=?').run(entry.rowid);
     }
     readStoredSnapshot(db,o.config);
     if(db.prepare('PRAGMA foreign_key_check').all().length)throw 0;
     db.exec(commit?'COMMIT':'ROLLBACK');
     return revision;
    }catch(error){
     if(db.isTransaction)try{db.exec('ROLLBACK');}catch{}
     throw error;
    }
   };
   try{run(false);}catch{throw new OpsError('SAVE_UNLOADABLE');}
   const replacedDirectory=join(o.dataDir,'replaced-'+utcStamp(now())+'-'+randomBytes(3).toString('hex'));
   mkdirSync(replacedDirectory,{mode:0o700});
   db.prepare('VACUUM INTO ?').run(join(replacedDirectory,'world.sqlite'));
   let revision:number;
   try{revision=run(true);}catch{throw new OpsError('RESTORE_FAILED');}
   return {seq:Number(row.seq),revision,wave:Number(row.wave),gameMs:Number(row.gameMs),replacedDirectory};
  }finally{db.close();}
 }finally{release();}
}
