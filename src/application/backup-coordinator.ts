import type {GameEngine} from './engine.js';
import type {BackupResult} from './store-port.js';
type Coordinator=(destination:string)=>Promise<BackupResult>;
const coordinators=new WeakMap<GameEngine,Coordinator>();
export function bindBackupCoordinator(engine:GameEngine,coordinator:Coordinator):void {coordinators.set(engine,coordinator);}
// Private application seam, deliberately absent from the ratified GameEngine and public HTTP boundary.
export function backupEngine(engine:GameEngine,destination:string):Promise<BackupResult> {const coordinator=coordinators.get(engine);if(!coordinator)return Promise.reject(new Error('BACKUP_UNAVAILABLE'));return coordinator(destination);}
