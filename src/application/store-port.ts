import type {WorldState} from '../domain/state.js';
import type {CommandResult,CustodyEntry,AdminOperation} from '../shared/contracts.js';
export interface IdentityLink {
 provider:'discord'|'simulator';providerUserId:string;playerId:string;
}
export interface StoredReceipt {
 commandId:string;actorKey:string;payloadHash:string;result:CommandResult;
}
export interface AuditEntry {
 eventId:string;requestId:string;actorId:'admin';operation:AdminOperation;
 resultCode:string;gameMs:number;wallMs:number;
}
export interface StoredCheckpoint {
 stateVersion:1;revision:number;world:WorldState;savedWallMs:number;gameMs:number;
}
export interface StoreLoad {
 checkpoint:StoredCheckpoint|null;identities:IdentityLink[];upgraded?:boolean; // run25: the stored world was upgraded on the way (the engine saves it at start)
}
export type SaveKind='initial'|'stage'|'cycle'|'mid'|'shutdown'|'backup'|'pause'|'window'|'migration'|'restore';
export interface CommitBatch {
 expectedRevision:number;checkpoint:Omit<StoredCheckpoint,'revision'>;
 identityInserts:IdentityLink[];receiptInserts:StoredReceipt[];custodyInserts:CustodyEntry[];auditInserts:AuditEntry[];
 saveKind?:SaveKind;
}
export interface SavedState {revision:number;gameMs:number;kind:SaveKind;world:WorldState}
export interface BackupResult {
 destination:string;schemaVersion:number;revision:number;integrity:'ok';createdWallMs:number;
}
export interface StorePort {
 /** After the open: the current accepted state (a copy), not the disk; the disk is saved() (8.3a D2). */
 load():StoreLoad;
 lookupIdentity(provider:IdentityLink['provider'],providerUserId:string):IdentityLink|null;
 findReceipt(commandId:string):StoredReceipt|null;
 /** Accepts a batch into memory; nothing is written except a 'window' save once the pending inserts reach the limit (then saved:'window').
  * beforeWindowSave is called just before that window is written; if it throws, the batch is not committed and nothing is written. */
 commit(batch:CommitBatch,beforeWindowSave?:()=>void):{revision:number;saved?:SaveKind};
 /** Writes the accepted state (world and pending inserts) to disk in one transaction (8.3a save points). */
 save(kind:SaveKind):{revision:number;bytes:number};
 /** The last state written to disk, or null before the first save. */
 saved():SavedState|null;
 /** After a freeze: drops what was accepted since the last save, so load() and custody() show the disk state (8.3a D7). */
 revertToSaved():void;
 custody(itemId:string,limit?:number):readonly CustodyEntry[];
 backup(destination:string):Promise<BackupResult>;
 close():void;
}
