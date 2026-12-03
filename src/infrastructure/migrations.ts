import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import type {WorldState} from '../domain/state.js';
import {canonicalJson} from '../shared/validation.js';
export const SCHEMA_VERSION=5;
const schema=`
CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, appliedAt INTEGER NOT NULL, migrationId TEXT NOT NULL, checksum TEXT NOT NULL) STRICT;
CREATE TABLE world(id INTEGER PRIMARY KEY CHECK(id=1),stateVersion INTEGER NOT NULL CHECK(stateVersion=1),revision INTEGER NOT NULL CHECK(revision>0),savedWallMs INTEGER NOT NULL CHECK(savedWallMs>=0),gameMs INTEGER NOT NULL CHECK(gameMs>=0),json TEXT NOT NULL CHECK(json_valid(json))) STRICT;
CREATE TABLE identities(provider TEXT NOT NULL CHECK(provider IN ('discord','simulator')),providerUserId TEXT NOT NULL,playerId TEXT NOT NULL UNIQUE,PRIMARY KEY(provider,providerUserId)) STRICT;
CREATE TABLE command_receipts(commandId TEXT PRIMARY KEY,actorKey TEXT NOT NULL,payloadHash TEXT NOT NULL,resultJson TEXT NOT NULL CHECK(json_valid(resultJson))) STRICT;
CREATE TABLE item_locations(itemId TEXT PRIMARY KEY,ownerId TEXT NOT NULL REFERENCES identities(playerId),locationKind TEXT NOT NULL,containerId TEXT NOT NULL,revision INTEGER NOT NULL,locationJson TEXT NOT NULL CHECK(json_valid(locationJson))) STRICT;
CREATE TABLE reward_events(eventId TEXT PRIMARY KEY,enemyId TEXT,waveId TEXT,json TEXT NOT NULL CHECK(json_valid(json))) STRICT;
CREATE TABLE custody_events(eventId TEXT PRIMARY KEY,itemId TEXT NOT NULL REFERENCES item_locations(itemId),ownerId TEXT NOT NULL REFERENCES identities(playerId),json TEXT NOT NULL CHECK(json_valid(json))) STRICT;
CREATE INDEX custody_item ON custody_events(itemId,eventId);
CREATE TABLE admin_audit(eventId TEXT PRIMARY KEY,requestId TEXT NOT NULL,json TEXT NOT NULL CHECK(json_valid(json))) STRICT;
`;
const checksum=createHash('sha256').update(schema).digest('hex');
const generalizedSchema="CREATE INDEX custody_item_sequence ON custody_events(itemId); CREATE INDEX reward_kind ON reward_events(json_extract(json, '$.kind'),eventId);";
const generalizedChecksum=createHash('sha256').update(generalizedSchema).digest('hex');
const runOutcomeSchema="CREATE TABLE run_outcome_integrity(eventId TEXT PRIMARY KEY, rowJson TEXT NOT NULL, sha256 TEXT NOT NULL CHECK(length(sha256)=64)) STRICT;";
const adminControlSchema="CREATE TABLE admin_control_integrity(eventId TEXT PRIMARY KEY, rowJson TEXT NOT NULL, auditJson TEXT NOT NULL, receiptJson TEXT NOT NULL, sha256 TEXT NOT NULL CHECK(length(sha256)=64)) STRICT;";
const adminControlChecksum=createHash('sha256').update(adminControlSchema).digest('hex');
const runOutcomeChecksum=createHash('sha256').update(runOutcomeSchema).digest('hex');
// Schema 5 (8.3a, user decision 2026-11-07): no reward ledger, seals or item projections; bounded receipt/audit/custody windows and
// the 5 latest start-of-cycle saves. Applied in two parts around the custody/receipt/audit window copy of upgradeLighten.
const lightenCreate=`DROP TABLE admin_control_integrity;
DROP TABLE run_outcome_integrity;
DROP INDEX reward_kind;
DROP TABLE reward_events;
CREATE TABLE custody_v5(eventId TEXT PRIMARY KEY,itemId TEXT NOT NULL,ownerId TEXT NOT NULL,json TEXT NOT NULL CHECK(json_valid(json))) STRICT;`;
const lightenFinish=`DROP TABLE custody_events;
DROP TABLE item_locations;
ALTER TABLE custody_v5 RENAME TO custody_events;
CREATE INDEX custody_item ON custody_events(itemId);
CREATE TABLE cycle_saves(seq INTEGER PRIMARY KEY,createdWallMs INTEGER NOT NULL CHECK(createdWallMs>=0),runId TEXT NOT NULL,waveId TEXT NOT NULL,wave INTEGER NOT NULL CHECK(wave>=1),gameMs INTEGER NOT NULL CHECK(gameMs>=0),revision INTEGER NOT NULL CHECK(revision>0),sha256 TEXT NOT NULL CHECK(length(sha256)=64),json TEXT NOT NULL CHECK(json_valid(json))) STRICT;
ALTER TABLE world ADD COLUMN kind TEXT NOT NULL DEFAULT 'stage' CHECK(kind IN ('initial','stage','cycle','mid','shutdown','backup','pause','window','migration','restore'));
ALTER TABLE world ADD COLUMN sha256 TEXT NOT NULL DEFAULT '';`;
const lightenChecksum=createHash('sha256').update(lightenCreate+'\n'+lightenFinish).digest('hex');
/** The migration DDL in application order (read-only; tests rebuild older schemas from it). */
export const MIGRATION_SQL=Object.freeze({schema,generalizedSchema,runOutcomeSchema,adminControlSchema,lightenCreate,lightenFinish});
export function migrate(db:DatabaseSync):void {
 const version=Number((db.prepare('PRAGMA user_version').get() as {user_version:number}).user_version);
 if(!Number.isSafeInteger(version)||version<0||version>SCHEMA_VERSION)throw new Error('UNSUPPORTED_SCHEMA');
 if(version===0){const tables=db.prepare("SELECT name FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").all();if(tables.length)throw new Error('UNKNOWN_SCHEMA');
 db.exec('BEGIN IMMEDIATE');try{db.exec(schema);db.prepare('INSERT INTO schema_migrations VALUES(1,?, ?,?)').run(Date.now(),'foundation-v1',checksum);db.exec('PRAGMA user_version=1');db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}
 validateSchema(db);
}

// Read-only known-schema validation; never bootstrap, migrate or normalize a loaded database.
export function validateSchema(db:DatabaseSync):number {
 const version=Number((db.prepare('PRAGMA user_version').get() as {user_version:number}).user_version);
 if(!Number.isSafeInteger(version)||version<1||version>SCHEMA_VERSION)throw new Error('UNSUPPORTED_SCHEMA');
 const records=db.prepare('SELECT version,appliedAt,migrationId,checksum FROM schema_migrations ORDER BY version').all() as {version:number;appliedAt:number;migrationId:string;checksum:string}[];
 if(records.some(r=>!Number.isSafeInteger(r.appliedAt)||r.appliedAt<0)||records.length!==version||records[0]!.version!==1||records[0]!.migrationId!=='foundation-v1'||records[0]!.checksum!==checksum||(version>=2&&(records[1]!.version!==2||records[1]!.migrationId!=='foundation-v2'||records[1]!.checksum!==generalizedChecksum))||(version>=3&&(records[2]!.version!==3||records[2]!.migrationId!=='run-outcome-integrity-v3'||records[2]!.checksum!==runOutcomeChecksum))||(version>=4&&(records[3]!.version!==4||records[3]!.migrationId!=='admin-control-integrity-v4'||records[3]!.checksum!==adminControlChecksum))||(version>=5&&(records[4]!.version!==5||records[4]!.migrationId!=='lighten-v5'||records[4]!.checksum!==lightenChecksum)))throw new Error('INVALID_SCHEMA');
 // Derive actual structure from the existing migration SQL, rather than maintain a second schema.
 const reference=new DatabaseSync(':memory:');try{reference.exec(schema);if(version>=2)reference.exec(generalizedSchema);if(version>=3)reference.exec(runOutcomeSchema);if(version>=4)reference.exec(adminControlSchema);if(version>=5){reference.exec(lightenCreate);reference.exec(lightenFinish);}
 const definitions=(connection:DatabaseSync)=>connection.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY type,name").all();
 if(JSON.stringify(definitions(db))!==JSON.stringify(definitions(reference)))throw new Error('INVALID_SCHEMA');
 }finally{reference.close();}
 const expected=version>=5?['admin_audit','command_receipts','custody_events','cycle_saves','identities','schema_migrations','world']:['admin_audit',...(version>=4?['admin_control_integrity']:[]),'command_receipts','custody_events','identities','item_locations','reward_events',...(version>=3?['run_outcome_integrity']:[]),'schema_migrations','world'];
 const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name").all() as {name:string}[];
 if(tables.map(t=>t.name).join(',')!==expected.join(','))throw new Error('INVALID_SCHEMA');
 const lists=db.prepare('PRAGMA table_list').all() as {name:string;strict:number}[];if(lists.some(t=>expected.includes(t.name)&&t.strict!==1))throw new Error('INVALID_SCHEMA');
 return version;
}

// The physical check of a database or copy: integrity_check reports ok and foreign_key_check finds nothing.
export function databaseIntact(db:DatabaseSync):boolean {
 const rows=db.prepare('PRAGMA integrity_check').all() as {integrity_check:string}[];
 return rows.length===1&&rows[0]!.integrity_check==='ok'&&db.prepare('PRAGMA foreign_key_check').all().length===0;
}
// The copy kept beside the database before an upgrade step: VACUUM INTO .before-<label>-<uuid>.sqlite, then the physical check.
export function copyBeforeUpgrade(db:DatabaseSync,file:string,label:string):void {
 const destination=file+'.before-'+label+'-'+randomUUID()+'.sqlite';db.prepare('VACUUM INTO ?').run(destination);
 const copy=new DatabaseSync(destination,{readOnly:true});try{if(!databaseIntact(copy))throw new Error('INVALID_BACKUP');}finally{copy.close();}
}

// Call only after the original world has been loaded and validated (light load since 8.3a; the ledger is not re-proved).
export function upgradeGeneralized(db:DatabaseSync,file:string,world:WorldState|null,validatedDataVersion:number):void {
 const version=Number((db.prepare('PRAGMA user_version').get() as {user_version:number}).user_version);if(version>=2)return;if(version!==1)throw new Error('UNSUPPORTED_SCHEMA');
 if(world)copyBeforeUpgrade(db,file,'foundation-v2');
 db.exec('BEGIN IMMEDIATE');try{if(Number((db.prepare('PRAGMA data_version').get() as {data_version:number}).data_version)!==validatedDataVersion||validateSchema(db)!==1)throw new Error('INVALID_SCHEMA');db.exec(generalizedSchema);if(world)db.prepare('UPDATE world SET json=? WHERE id=1').run(canonicalJson(world));db.prepare('INSERT INTO schema_migrations VALUES(2,?,?,?)').run(Date.now(),'foundation-v2',generalizedChecksum);db.exec('PRAGMA user_version=2');db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}
 migrate(db);
}

// Upgrade only a fully validated schema-2 database with no terminal rows to bless.
// Pre-existing unsealed outcomes must remain untouched and fail closed.
export function upgradeRunOutcomeIntegrity(db:DatabaseSync,file:string,world:WorldState|null,validatedDataVersion:number):void {
 const version=Number((db.prepare('PRAGMA user_version').get() as {user_version:number}).user_version);if(version>=3)return;if(version!==2)throw new Error('UNSUPPORTED_SCHEMA');
 if(Number((db.prepare("SELECT count(*) n FROM reward_events WHERE json_extract(json,'$.kind')='run-outcome'").get() as {n:number}).n)!==0)throw new Error('UNSEALED_RUN_OUTCOME');
 if(world)copyBeforeUpgrade(db,file,'run-outcome-v3');
 db.exec('BEGIN IMMEDIATE');try{if(Number((db.prepare('PRAGMA data_version').get() as {data_version:number}).data_version)!==validatedDataVersion||validateSchema(db)!==2||Number((db.prepare("SELECT count(*) n FROM reward_events WHERE json_extract(json,'$.kind')='run-outcome'").get() as {n:number}).n)!==0)throw new Error('INVALID_SCHEMA');db.exec(runOutcomeSchema);db.prepare('INSERT INTO schema_migrations VALUES(3,?,?,?)').run(Date.now(),'run-outcome-integrity-v3',runOutcomeChecksum);db.exec('PRAGMA user_version=3');db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}
}

export function upgradeAdminControlIntegrity(db:DatabaseSync,file:string,world:WorldState|null,validatedDataVersion:number):void {
 const version=validateSchema(db);if(version>=4)return;if(version!==3)throw new Error('UNSUPPORTED_SCHEMA');
 if(Number((db.prepare("SELECT count(*) n FROM reward_events WHERE json_extract(json,'$.kind')='admin-control'").get() as {n:number}).n))throw new Error('UNSEALED_ADMIN_CONTROL');
 if(world)copyBeforeUpgrade(db,file,'admin-control-v4');
 db.exec('BEGIN IMMEDIATE');try{if(Number((db.prepare('PRAGMA data_version').get() as {data_version:number}).data_version)!==validatedDataVersion||validateSchema(db)!==3)throw new Error('INVALID_SCHEMA');db.exec(adminControlSchema);db.prepare('INSERT INTO schema_migrations VALUES(4,?,?,?)').run(Date.now(),'admin-control-integrity-v4',adminControlChecksum);db.exec('PRAGMA user_version=4');db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}
}

// Schema 4 -> 5 (8.3a). The old ledger tables are dropped without being re-proved (user decision U4(3)); a VACUUM INTO copy of the
// schema-4 database is kept beside it first. Receipts and audit keep their 1000 newest rows (receipt kinds cannot be told apart
// here), custody keeps the 20 newest rows of each item still in the world. Errors roll back and leave the schema-4 file intact.
export function upgradeLighten(db:DatabaseSync,file:string,world:WorldState|null,validatedDataVersion:number):void {
 const version=validateSchema(db);if(version>=5)return;if(version!==4)throw new Error('UNSUPPORTED_SCHEMA');
 if(world)copyBeforeUpgrade(db,file,'lighten-v5');
 db.exec('PRAGMA foreign_keys=OFF');
 try{
  db.exec('BEGIN IMMEDIATE');
  try{
   if(Number((db.prepare('PRAGMA data_version').get() as {data_version:number}).data_version)!==validatedDataVersion||validateSchema(db)!==4)throw new Error('INVALID_SCHEMA');
   // 4.1 backfill (formerly done by every store open): an HD world from before hdKillEventIds gets them from its own ledger rows.
   if(world&&world.phase==='hero-defense'&&world.tdOutcome&&!Object.hasOwn(world,'hdKillEventIds')){
    const handoff=db.prepare('SELECT json FROM reward_events WHERE eventId=?').get(world.tdOutcome.transitionId) as {json:string}|undefined,row=handoff?JSON.parse(handoff.json) as {kind?:unknown;runId?:unknown;waveId?:unknown}:null;
    if(!row||row.kind!=='td-handoff'||row.runId!==world.runId||row.waveId!==world.waveId)throw new Error('STORAGE_INVALID');
    const ids=(db.prepare("SELECT eventId FROM reward_events WHERE substr(eventId,1,7)='hdkill_' AND json_extract(json,'$.runId')=? AND json_extract(json,'$.waveId')=? ORDER BY eventId").all(world.runId,world.waveId) as {eventId:string}[]).map(r=>r.eventId);
    const next=structuredClone(world);next.hdKillEventIds=ids;db.prepare('UPDATE world SET json=? WHERE id=1').run(canonicalJson(next));
   }
   db.exec(lightenCreate);
   db.exec(`INSERT INTO custody_v5(eventId,itemId,ownerId,json)
 SELECT eventId,itemId,ownerId,json FROM (
  SELECT rowid r,eventId,itemId,ownerId,json,row_number() OVER (PARTITION BY itemId ORDER BY rowid DESC) n FROM custody_events
  WHERE itemId IN (SELECT json_extract(value,'$.id') FROM json_each((SELECT json FROM world WHERE id=1),'$.items'))
 ) WHERE n<=20 ORDER BY r;
DELETE FROM command_receipts WHERE rowid NOT IN (SELECT rowid FROM command_receipts ORDER BY rowid DESC LIMIT 1000);
DELETE FROM admin_audit WHERE rowid NOT IN (SELECT rowid FROM admin_audit ORDER BY rowid DESC LIMIT 1000);`);
   db.exec(lightenFinish);
   const saved=db.prepare('SELECT json FROM world WHERE id=1').get() as {json:string}|undefined;
   if(saved)db.prepare("UPDATE world SET kind='migration',sha256=? WHERE id=1").run(createHash('sha256').update(saved.json).digest('hex'));
   db.prepare('INSERT INTO schema_migrations VALUES(5,?,?,?)').run(Date.now(),'lighten-v5',lightenChecksum);db.exec('PRAGMA user_version=5');db.exec('COMMIT');
  }catch(error){db.exec('ROLLBACK');throw error;}
 }finally{db.exec('PRAGMA foreign_keys=ON');}
 if(db.prepare('PRAGMA foreign_key_check').all().length)throw new Error('INVALID_SCHEMA');
 db.exec('VACUUM');
}

// Read-only schema version probe for operator tooling; a missing or unreadable file yields null and never creates a database.
export function probeSchemaVersion(file:string):number|null {
 let db:DatabaseSync|undefined;
 try{db=new DatabaseSync(file,{readOnly:true});return Number((db.prepare('PRAGMA user_version').get() as {user_version:number}).user_version);}
 catch{return null;}
 finally{db?.close();}
}
