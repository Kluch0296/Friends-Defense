import {DatabaseSync,backup,type StatementSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname,join,resolve} from 'node:path';
import type {StorePort,StoreLoad,IdentityLink,StoredReceipt,StoredCheckpoint,CommitBatch,BackupResult,AuditEntry,SaveKind,SavedState} from '../application/store-port.js';
import type {CustodyEntry,CommandResult} from '../shared/contracts.js';
import {validateWorld,restoreWorldInfo} from '../domain/state.js';
import type {WorldState} from '../domain/state.js';
import type {GameConfig} from '../domain/config.js';
import {canonicalJson,isCommandResult,isCustodyEntry,validateAdminOperation,exact,string,integer,oneOf} from '../shared/validation.js';
import {publishCheckedCopy} from './backup-files.js';
import {migrate,validateSchema,databaseIntact,upgradeGeneralized,upgradeRunOutcomeIntegrity,upgradeAdminControlIntegrity,upgradeLighten,copyBeforeUpgrade,SCHEMA_VERSION} from './migrations.js';
import {needsRunLegacySplit} from '../domain/progression.js';
export class CommitError extends Error {constructor(public readonly outcome:'not-committed'|'uncertain'){super('STORAGE_UNAVAILABLE');}}
// Retention of schema 5 (8.3a, user decision 2026-11-07): newest receipts and admin audit rows, newest custody rows per live item,
// newest start-of-cycle saves, and the most unsaved inserts the store holds before it saves on its own (used from P2 on).
export const RECEIPT_WINDOW=1000,AUDIT_WINDOW=1000,CUSTODY_PER_ITEM=20,CYCLE_SAVES_KEPT=5,PENDING_SAVE_LIMIT=1000;
const SAVE_KINDS:readonly unknown[]=['initial','stage','cycle','mid','shutdown','backup','pause','window','migration','restore'];
const sha256=(text:string)=>createHash('sha256').update(text).digest('hex');
function receiptValid(r:StoredReceipt):boolean {
 if(!exact(r,{commandId:string(),actorKey:string(512),payloadHash:v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),result:isCommandResult})||r.commandId!==r.result.commandId)return false;
 return r.actorKey==='admin:admin'?r.commandId.startsWith('admin:'):r.actorKey.startsWith('discord:')&&r.actorKey.length>8?(r.commandId.startsWith('discord:')||r.commandId.startsWith('web:')):r.actorKey.startsWith('simulator:sim:')&&r.actorKey.length>14&&r.commandId.startsWith('sim:');
}
// A receipt naming a player names one of the world, and (except admin receipts) the identity of the receipt's own actor.
function receiptOwnerValid(r:StoredReceipt,world:WorldState,identity:(provider:IdentityLink['provider'],providerUserId:string)=>IdentityLink|null):boolean {
 const playerId=r.result.data?.playerId;if(!playerId)return true;if(!world.players.some(p=>p.id===playerId))return false;if(r.actorKey==='admin:admin')return true;
 const provider=r.actorKey.startsWith('discord:')?'discord':'simulator';return identity(provider,r.actorKey.slice(provider.length+1))?.playerId===playerId;
}
const identityValid=(i:unknown):i is IdentityLink=>exact(i,{provider:oneOf('discord','simulator'),providerUserId:string(),playerId:string()});
export const auditValid=(e:unknown,world:WorldState):e is AuditEntry=>exact(e,{eventId:string(),requestId:string(),actorId:oneOf('admin'),operation:validateAdminOperation,resultCode:string(64),gameMs:integer(0,world.gameMs),wallMs:integer(0,world.lastObservedWallMs)});
// Batch and checkpoint keys are checked without walking the world: the world itself is validated once, before it is saved.
const checkpointRules:Record<string,(v:unknown)=>boolean>={stateVersion:oneOf(1),world:v=>!!v&&typeof v==='object'&&!Array.isArray(v),savedWallMs:integer(),gameMs:integer()};
const batchRules:Record<string,(v:unknown)=>boolean>={expectedRevision:integer(),checkpoint:v=>keysValid(v,checkpointRules,{}),identityInserts:Array.isArray,receiptInserts:Array.isArray,custodyInserts:Array.isArray,auditInserts:Array.isArray};
const batchOptional:Record<string,(v:unknown)=>boolean>={saveKind:v=>SAVE_KINDS.includes(v)};
function keysValid(v:unknown,rules:Record<string,(v:unknown)=>boolean>,optional:Record<string,(v:unknown)=>boolean>):boolean {
 if(!v||typeof v!=='object'||Array.isArray(v))return false;const value=v as Record<string,unknown>;
 return Object.keys(value).every(k=>Object.hasOwn(rules,k)||Object.hasOwn(optional,k)&&optional[k]!(value[k]))&&Object.entries(rules).every(([k,rule])=>Object.hasOwn(value,k)&&rule(value[k]));
}
type WorldRow={id:number;stateVersion:number;revision:number;savedWallMs:number;gameMs:number;json:string;kind?:string;sha256?:string};
type Saved={json:string;revision:number;gameMs:number;savedWallMs:number;kind:SaveKind};
// Item identity of the saved world: an item keeps owner, catalog entry and starter flag; only a lost item may leave the world (8.3a D8):
// lost at the last save, or tombstoned by a pending custody row (the Preparation entry loses and folds battle gear in the same step).
type SavedItem={ownerId:string;catalogId:string;starter:boolean;lost:boolean};
const itemIdentities=(world:WorldState)=>new Map<string,SavedItem>(world.items.map(i=>[i.id,{ownerId:i.ownerId,catalogId:i.catalogId,starter:i.starter,lost:i.location.kind==='lost'}]));
const itemsKeepIdentity=(saved:Map<string,SavedItem>,world:WorldState,tombstoned:Set<string>)=>{const next=new Map(world.items.map(i=>[i.id,i]));for(const [id,old] of saved){const item=next.get(id);if(item?item.ownerId!==old.ownerId||item.catalogId!==old.catalogId||item.starter!==old.starter:!old.lost&&!tombstoned.has(id))return false;}return true;};
// The light load check of an open (8.3a): schema, world row and sha256, one world validation, one identity per player, receipts and audit.
// Exported so that ops restore --save runs the very check the service runs on open, inside its transaction before COMMIT (8.3a R1, M1).
export function readStoredSnapshot(db:DatabaseSync,config?:GameConfig):{load:StoreLoad;row:WorldRow|null} {
 const version=validateSchema(db);
 const rows=db.prepare('SELECT * FROM world').all() as WorldRow[];
 const identities=(db.prepare('SELECT provider,providerUserId,playerId FROM identities ORDER BY playerId').all() as unknown as IdentityLink[]).map(i=>({provider:i.provider,providerUserId:i.providerUserId,playerId:i.playerId}));
 if(rows.length===0){for(const {name} of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT IN ('schema_migrations','world')").all() as {name:string}[])if(Number((db.prepare('SELECT count(*) n FROM '+name).get() as {n:number}).n)!==0)throw new Error('STORAGE_INVALID');return {load:{checkpoint:null,identities:[]},row:null};}
 if(rows.length!==1)throw new Error('STORAGE_INVALID');const row=rows[0]!;
 if(version>=5&&(!SAVE_KINDS.includes(row.kind)||row.sha256!==sha256(row.json)))throw new Error('STORAGE_INVALID');
 const raw=JSON.parse(row.json);
 if(!raw||typeof raw!=='object'||(version===1?Object.hasOwn(raw,'worldFormat'):raw.worldFormat!==2))throw new Error('STORAGE_INVALID');
 const restored=restoreWorldInfo(raw,config),world=restored.world;
 if(row.id!==1||row.stateVersion!==1||!integer(1)(row.revision)||!integer()(row.savedWallMs)||row.gameMs!==world.gameMs)throw new Error('STORAGE_INVALID');
 if(identities.length!==world.players.length||new Set(identities.map(i=>i.playerId)).size!==identities.length||identities.some(i=>!string()(i.providerUserId)||!['discord','simulator'].includes(i.provider)||!world.players.some(p=>p.id===i.playerId)))throw new Error('STORAGE_INVALID');
 const identity=(provider:IdentityLink['provider'],providerUserId:string)=>identities.find(i=>i.provider===provider&&i.providerUserId===providerUserId)??null;
 for(const entry of db.prepare('SELECT commandId,actorKey,payloadHash,resultJson FROM command_receipts').iterate() as Iterable<{commandId:string;actorKey:string;payloadHash:string;resultJson:string}>){
 const r={commandId:entry.commandId,actorKey:entry.actorKey,payloadHash:entry.payloadHash,result:JSON.parse(entry.resultJson) as CommandResult};if(!receiptValid(r)||!receiptOwnerValid(r,world,identity))throw new Error('STORAGE_INVALID');
 }
 for(const entry of db.prepare('SELECT eventId,requestId,json FROM admin_audit').iterate() as Iterable<{eventId:string;requestId:string;json:string}>){const e=JSON.parse(entry.json);if(!auditValid(e,world)||e.eventId!==entry.eventId||e.requestId!==entry.requestId)throw new Error('STORAGE_INVALID');}
 return {load:{checkpoint:{stateVersion:1 as const,revision:row.revision,world,savedWallMs:row.savedWallMs,gameMs:row.gameMs},identities,upgraded:restored.upgraded},row};
}
// Statements of the lookups and of the save writes, prepared once per connection after the upgrades (the tables are those of schema 5).
// The world row is prepared at every save: the fault drills create their trigger when that statement is prepared inside the transaction.
const statements=(db:DatabaseSync)=>({
 identity:db.prepare('SELECT provider,providerUserId,playerId FROM identities WHERE provider=? AND providerUserId=?'),
 receipt:db.prepare('SELECT * FROM command_receipts WHERE commandId=?'),
 custodyJson:db.prepare('SELECT json FROM custody_events WHERE eventId=?'),auditJson:db.prepare('SELECT json FROM admin_audit WHERE eventId=?'),
 identityInsert:db.prepare('INSERT INTO identities VALUES(?,?,?)'),identityCount:db.prepare('SELECT count(*) n FROM identities'),
 receiptInsert:db.prepare('INSERT INTO command_receipts VALUES(?,?,?,?)'),custodyInsert:db.prepare('INSERT INTO custody_events VALUES(?,?,?,?)'),auditInsert:db.prepare('INSERT INTO admin_audit VALUES(?,?,?)'),
 cycleInsert:db.prepare('INSERT INTO cycle_saves(createdWallMs,runId,waveId,wave,gameMs,revision,sha256,json) VALUES(?,?,?,?,?,?,?,?)'),cycleTrim:db.prepare('DELETE FROM cycle_saves WHERE seq NOT IN (SELECT seq FROM cycle_saves ORDER BY seq DESC LIMIT ?)'),
 receiptTrim:db.prepare('DELETE FROM command_receipts WHERE rowid NOT IN (SELECT rowid FROM command_receipts ORDER BY rowid DESC LIMIT ?)'),
 auditTrim:db.prepare('DELETE FROM admin_audit WHERE rowid NOT IN (SELECT rowid FROM admin_audit ORDER BY rowid DESC LIMIT ?)'),
 custodyOrphans:db.prepare("DELETE FROM custody_events WHERE itemId NOT IN (SELECT json_extract(value,'$.id') FROM json_each(?,'$.items'))"),
 custodyTrim:db.prepare('DELETE FROM custody_events WHERE itemId=? AND rowid NOT IN (SELECT rowid FROM custody_events WHERE itemId=? ORDER BY rowid DESC LIMIT ?)')
}) satisfies Record<string,StatementSync>;
export class SQLiteStore implements StorePort {
 private db:DatabaseSync;private sql:ReturnType<typeof statements>;private closed=false;
 // Accepted state: the checkpoint of the last commit, and the inserts not yet written by save(). lastSaved is the disk state.
 private upgraded=false;private current:StoredCheckpoint|null=null;private lastSaved:Saved|null=null;private savedItems=new Map<string,SavedItem>();private loadedDataVersion=-1;
 // Set when a write may or may not have reached the disk: the next commit is taken only at the disk revision, after a reload.
 private uncertain=false;
 private pendingIdentities:IdentityLink[]=[];private pendingReceipts=new Map<string,StoredReceipt>();private pendingCustody=new Map<string,CustodyEntry>();private pendingAudit=new Map<string,AuditEntry>();
 private dataVersion():number{return Number((this.db.prepare('PRAGMA data_version').get() as {data_version:number}).data_version);}
 constructor(file:string,private readonly backupMetadata:{configChecksum:string|null;buildChecksum:string|null;appVersion?:string}={configChecksum:null,buildChecksum:null},private readonly config?:GameConfig){
 let db:DatabaseSync|undefined;try{db=new DatabaseSync(file);db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000; PRAGMA journal_size_limit=4194304; PRAGMA wal_autocheckpoint=768;');migrate(db);
 if(!databaseIntact(db))throw 0;
 this.db=db;
 // An older schema is upgraded step by step, each step from a fresh light load; a schema-5 database is loaded once.
 if(Number((db.prepare('PRAGMA user_version').get() as {user_version:number}).user_version)<SCHEMA_VERSION){const world=()=>this.read().load.checkpoint?.world??null;
 upgradeGeneralized(db,file,world(),this.loadedDataVersion);upgradeRunOutcomeIntegrity(db,file,world(),this.loadedDataVersion);upgradeAdminControlIntegrity(db,file,world(),this.loadedDataVersion);upgradeLighten(db,file,world(),this.loadedDataVersion);}
 // Epic 9 ticket 2: the run/legacy split rewrites saved profiles at this load; keep the pre-split database beside it (schema stays 5).
 if(this.config){const row=db.prepare('SELECT json FROM world WHERE id=1').get() as {json:string}|undefined;if(row){const raw=JSON.parse(row.json);if(raw?.worldFormat===2&&needsRunLegacySplit(raw))copyBeforeUpgrade(db,file,'run-legacy-split');}}
 this.sql=statements(db);this.adopt(this.read());
 }catch{db?.close();throw new Error('STORAGE_INVALID');}}
 // The disk becomes the accepted and the saved state; nothing is pending.
 private adopt({load,row}:{load:StoreLoad;row:WorldRow|null}):void {this.upgraded=load.upgraded===true;this.current=load.checkpoint;this.lastSaved=row&&load.checkpoint?{json:row.json,revision:row.revision,gameMs:row.gameMs,savedWallMs:row.savedWallMs,kind:row.kind as SaveKind}:null;this.savedItems=load.checkpoint?itemIdentities(load.checkpoint.world):new Map();this.pendingIdentities=[];this.pendingReceipts.clear();this.pendingCustody.clear();this.pendingAudit.clear();this.uncertain=false;}
 private fail(outcome:'not-committed'|'uncertain'):CommitError {if(outcome==='uncertain')this.uncertain=true;return new CommitError(outcome);}
 private diskRevision():number{return Number((this.db.prepare('SELECT revision FROM world WHERE id=1').get() as {revision:number}|undefined)?.revision??0);}
 // Light load: schema, world row (sha256 since schema 5), one world validation, identities, and the bounded receipt/audit windows.
 private read():{load:StoreLoad;row:WorldRow|null} {
 const ownTransaction=!this.db.isTransaction;
 try{if(ownTransaction)this.db.exec('BEGIN IMMEDIATE');const version=this.dataVersion(),snapshot=readStoredSnapshot(this.db,this.config);if(ownTransaction)this.db.exec('COMMIT');this.loadedDataVersion=version;return snapshot;
 }catch{this.loadedDataVersion=-1;if(ownTransaction&&this.db.isTransaction)try{this.db.exec('ROLLBACK');}catch{}throw new Error('STORAGE_INVALID');}
 }
 // After the open, load() is the accepted state (a copy), not the disk; the disk is saved() (8.3a D2).
 load():StoreLoad {
 const current=this.current;if(!current)return {checkpoint:null,identities:[]};
 const stored=(this.db.prepare('SELECT provider,providerUserId,playerId FROM identities').all() as unknown as IdentityLink[]).map(i=>({provider:i.provider,providerUserId:i.providerUserId,playerId:i.playerId}));
 const identities=[...stored,...this.pendingIdentities.map(i=>({...i}))].sort((a,b)=>a.playerId<b.playerId?-1:a.playerId>b.playerId?1:0);
 return {checkpoint:structuredClone(current),identities,...(this.upgraded?{upgraded:true}:{})};
 }
 private storedIdentity(provider:IdentityLink['provider'],providerUserId:string):IdentityLink|null {const r=this.sql.identity.get(provider,providerUserId);return r?structuredClone(r) as unknown as IdentityLink:null;}
 lookupIdentity(provider:IdentityLink['provider'],providerUserId:string):IdentityLink|null {const pending=this.pendingIdentities.find(i=>i.provider===provider&&i.providerUserId===providerUserId);return pending?structuredClone(pending):this.storedIdentity(provider,providerUserId);}
 private storedReceipt(commandId:string):StoredReceipt|null {
 const r=this.sql.receipt.get(commandId) as {commandId:string;actorKey:string;payloadHash:string;resultJson:string}|undefined;if(!r)return null;
 const receipt={commandId:r.commandId,actorKey:r.actorKey,payloadHash:r.payloadHash,result:JSON.parse(r.resultJson) as CommandResult};if(!receiptValid(receipt))throw new Error('STORAGE_INVALID');return receipt;
 }
 findReceipt(commandId:string):StoredReceipt|null {const pending=this.pendingReceipts.get(commandId);return pending?structuredClone(pending):this.storedReceipt(commandId);}
 private storedJson(table:'custody_events'|'admin_audit',id:string):string|null {return ((table==='custody_events'?this.sql.custodyJson:this.sql.auditJson).get(id) as {json:string}|undefined)?.json??null;}
 // Accepts a batch into memory: expected revision, insert shapes and immutability (pending and saved rows). No world walk here.
 // Nothing is written here: save() writes at the save points of the engine, or on its own once the pending inserts reach
 // PENDING_SAVE_LIMIT ('window', reported as saved); a failed window save rolls the acceptance back. beforeWindowSave runs before the
 // window is written (the engine checks the frame, 8.3b R1): if it throws, the batch is not committed and nothing is written.
 commit(batch:CommitBatch,beforeWindowSave?:()=>void):{revision:number;saved?:SaveKind} {
 if(this.uncertain){
  // After an uncertain write only the disk is known: a batch for another revision is refused, one for the disk revision reloads it.
  let disk:number;try{disk=this.diskRevision();}catch{throw this.fail('uncertain');}if(!batch||batch.expectedRevision!==disk)throw this.fail('uncertain');
  try{const {load}=this.read(),row=this.db.prepare('SELECT * FROM world').get() as WorldRow|undefined;this.adopt({load,row:row??null});}catch{throw this.fail('uncertain');}
 }
 const previous=this.current,added={identities:this.pendingIdentities.length,receipts:[] as string[],custody:[] as string[],audit:[] as string[]};
 const undo=()=>{this.current=previous;this.pendingIdentities.length=added.identities;for(const id of added.receipts)this.pendingReceipts.delete(id);for(const id of added.custody)this.pendingCustody.delete(id);for(const id of added.audit)this.pendingAudit.delete(id);};
 try{
 if(!keysValid(batch,batchRules,batchOptional)||batch.checkpoint.gameMs!==batch.checkpoint.world.gameMs||batch.expectedRevision!==(previous?.revision??0))throw 0;
 const world=batch.checkpoint.world;
 for(const i of batch.identityInserts){
 if(!identityValid(i)||!world.players.some(p=>p.id===i.playerId))throw 0;
 const existing=this.lookupIdentity(i.provider,i.providerUserId)??this.pendingIdentities.find(x=>x.playerId===i.playerId)??(this.db.prepare('SELECT provider,providerUserId,playerId FROM identities WHERE playerId=?').get(i.playerId) as unknown as IdentityLink|undefined)??null;
 if(existing){if(canonicalJson({provider:existing.provider,providerUserId:existing.providerUserId,playerId:existing.playerId})!==canonicalJson(i))throw 0;}else this.pendingIdentities.push(structuredClone(i));
 }
 for(const r of batch.receiptInserts){
 if(!receiptValid(r)||!receiptOwnerValid(r,world,(provider,user)=>this.lookupIdentity(provider,user)))throw 0;
 const existing=this.findReceipt(r.commandId);if(existing){if(canonicalJson(existing)!==canonicalJson(r))throw 0;}else{this.pendingReceipts.set(r.commandId,structuredClone(r));added.receipts.push(r.commandId);}
 }
 for(const e of batch.custodyInserts){
 if(!isCustodyEntry(e)||!this.custodyAfterTombstone(e))throw 0;const json=canonicalJson(e),existing=this.pendingCustody.get(e.id);
 const stored=existing?canonicalJson(existing):this.storedJson('custody_events',e.id);if(stored!==null){if(stored!==json)throw 0;}else{this.pendingCustody.set(e.id,structuredClone(e));added.custody.push(e.id);}
 }
 for(const e of batch.auditInserts){
 if(!auditValid(e,world))throw 0;const json=canonicalJson(e),existing=this.pendingAudit.get(e.eventId);
 const stored=existing?canonicalJson(existing):this.storedJson('admin_audit',e.eventId);if(stored!==null){if(stored!==json)throw 0;}else{this.pendingAudit.set(e.eventId,structuredClone(e));added.audit.push(e.eventId);}
 }
 this.current={stateVersion:1,revision:(previous?.revision??0)+1,world,savedWallMs:batch.checkpoint.savedWallMs,gameMs:world.gameMs};
 }catch{undo();throw this.fail('not-committed');}
 if(this.pendingReceipts.size+this.pendingCustody.size+this.pendingAudit.size>=PENDING_SAVE_LIMIT){try{beforeWindowSave?.();}catch{undo();throw this.fail('not-committed');}try{this.save('window');}catch(error){undo();throw error instanceof CommitError?error:this.fail('uncertain');}return {revision:this.current.revision,saved:'window'};}
 return {revision:this.current.revision};
 }
 // A lost item stays lost: its next custody row (pending or saved) may only repeat the tombstone. One indexed lookup per insert.
 private custodyAfterTombstone(e:CustodyEntry):boolean {
  const pending=[...this.pendingCustody.values()].filter(x=>x.itemId===e.itemId&&x.id!==e.id).at(-1),stored=pending?null:this.db.prepare('SELECT json FROM custody_events WHERE itemId=? AND eventId<>? ORDER BY rowid DESC LIMIT 1').get(e.itemId,e.id) as {json:string}|undefined,last=pending??(stored?JSON.parse(stored.json) as CustodyEntry:null);
  return !last||last.to.kind!=='lost'||canonicalJson(last.to)===canonicalJson(e.to);
 }
 // Writes the accepted world and every pending insert in one transaction, trims the windows and, for 'cycle', keeps a cycle save.
 save(kind:SaveKind):{revision:number;bytes:number} {
 const current=this.current,before=this.lastSaved?.revision??0;let begun=false,json='';
 if(!current||!SAVE_KINDS.includes(kind))throw new CommitError('not-committed');
 try{
 const world=current.world;validateWorld(world);if(!itemsKeepIdentity(this.savedItems,world,new Set([...this.pendingCustody.values()].filter(e=>e.to.kind==='lost').map(e=>e.itemId))))throw 0;json=canonicalJson(world);const hash=sha256(json);
 this.db.exec('BEGIN IMMEDIATE');begun=true;
 // Another connection wrote since this connection last read or saved (data_version): the disk is re-validated (light load) first,
 // so an external schema, version, trigger or row change refuses the save instead of being written over.
 const version=this.dataVersion();if(version!==this.loadedDataVersion)this.read();if(this.diskRevision()!==before)throw 0;
 this.db.prepare('INSERT INTO world VALUES(1,1,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,savedWallMs=excluded.savedWallMs,gameMs=excluded.gameMs,json=excluded.json,kind=excluded.kind,sha256=excluded.sha256').run(current.revision,current.savedWallMs,world.gameMs,json,kind,hash);
 for(const i of this.pendingIdentities){const existing=this.storedIdentity(i.provider,i.providerUserId);if(existing){if(canonicalJson(existing)!==canonicalJson(i))throw 0;}else this.sql.identityInsert.run(i.provider,i.providerUserId,i.playerId);}
 // Every player has exactly one identity (the load check); a world that breaks it is not written.
 if(Number((this.sql.identityCount.get() as {n:number}).n)!==world.players.length)throw 0;
 for(const r of this.pendingReceipts.values())this.sql.receiptInsert.run(r.commandId,r.actorKey,r.payloadHash,canonicalJson(r.result));
 for(const e of this.pendingCustody.values())this.sql.custodyInsert.run(e.id,e.itemId,e.ownerId,canonicalJson(e));
 for(const e of this.pendingAudit.values())this.sql.auditInsert.run(e.eventId,e.requestId,canonicalJson(e));
 if(kind==='cycle'){this.sql.cycleInsert.run(current.savedWallMs,world.runId,world.waveId,world.wave,world.gameMs,current.revision,hash,json);this.sql.cycleTrim.run(CYCLE_SAVES_KEPT);}
 this.sql.receiptTrim.run(RECEIPT_WINDOW);this.sql.auditTrim.run(AUDIT_WINDOW);this.sql.custodyOrphans.run(json);
 for(const itemId of new Set([...this.pendingCustody.values()].map(e=>e.itemId)))this.sql.custodyTrim.run(itemId,itemId,CUSTODY_PER_ITEM);
 this.db.exec('COMMIT');this.loadedDataVersion=version;
 }catch(cause){const c=cause as {code?:unknown;errcode?:unknown;errstr?:unknown;message?:unknown}|null|undefined;console.error('SQLITE_SAVE_FAULT kind='+String(kind)+': '+String(c?.code??'-')+' errcode='+String(c?.errcode??'-')+' '+String(c?.message??cause).slice(0,300));let outcome:'not-committed'|'uncertain'='uncertain';try{if(begun&&this.db.isTransaction)this.db.exec('ROLLBACK');if(this.diskRevision()===before)outcome='not-committed';}catch{}throw this.fail(outcome);}
 this.pendingIdentities=[];this.pendingReceipts.clear();this.pendingCustody.clear();this.pendingAudit.clear();
 this.lastSaved={json,revision:current.revision,gameMs:current.world.gameMs,savedWallMs:current.savedWallMs,kind};this.savedItems=itemIdentities(current.world);
 return {revision:current.revision,bytes:Buffer.byteLength(json)};
 }
 // After a freeze (8.3a D7): everything accepted since the last save is dropped, so load(), custody() and the lookups show the disk state.
 revertToSaved():void {const s=this.lastSaved;this.current=s?{stateVersion:1,revision:s.revision,world:restoreWorldInfo(JSON.parse(s.json),this.config).world,savedWallMs:s.savedWallMs,gameMs:s.gameMs}:null;this.pendingIdentities=[];this.pendingReceipts.clear();this.pendingCustody.clear();this.pendingAudit.clear();}
 saved():SavedState|null {const s=this.lastSaved;return s?{revision:s.revision,gameMs:s.gameMs,kind:s.kind,world:restoreWorldInfo(JSON.parse(s.json),this.config).world}:null;}
 custody(itemId:string,limit=100):readonly CustodyEntry[]{
 const n=Math.max(1,Math.min(500,Number.isSafeInteger(limit)?limit:100)),pending=[...this.pendingCustody.values()].filter(e=>e.itemId===itemId);
 const stored=(this.db.prepare('SELECT json FROM custody_events WHERE itemId=? ORDER BY rowid DESC LIMIT ?').all(itemId,n) as {json:string}[]).reverse().map(e=>JSON.parse(e.json) as CustodyEntry);
 return structuredClone([...stored,...pending].slice(-n));
 }
 async backup(destination:string):Promise<BackupResult>{
 const parent=resolve(dirname(destination)),directory=mkdtempSync(join(parent,'.friends-defense-backup-')),temporary=join(directory,'world.sqlite');
 if(dirname(resolve(directory))!==parent)throw new Error('INVALID_BACKUP_PATH');
 try{
 await backup(this.db,temporary);
 // The copy gets the integrity and version checks of the offline path. The world
 // check stays with ops verify and restore, so the engine queue is not held by a second load of the copy.
 const metadata=await publishCheckedCopy(temporary,destination,{expectedVersion:SCHEMA_VERSION,kind:'online',identity:{appVersion:this.backupMetadata.appVersion??'unknown',configChecksum:this.backupMetadata.configChecksum,buildChecksum:this.backupMetadata.buildChecksum},now:()=>Date.now()});
 return {destination,schemaVersion:metadata.schemaVersion,revision:metadata.revision,integrity:'ok',createdWallMs:metadata.createdWallMs};
 }finally{rmSync(directory,{recursive:true,force:true});}
 }
 close():void{if(this.closed)return;this.closed=true;this.db.close();}
}
