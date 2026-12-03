import type {AdminOperation,PlayerCommand} from '../shared/contracts.js';
import type {GameConfig} from '../domain/config.js';
import type {WorldState,PlayerRecord,FiniteTask,MovementTask} from '../domain/state.js';
import type {CustodyEntry} from '../shared/contracts.js';
import type {Decision} from './commands.js';
export type TaskNotice={playerId:string;taskId:string;message:string};
export type DomainIntents={custodyInserts:CustodyEntry[];taskNotices?:TaskNotice[]};
export type PlayerDomainHandler=(world:WorldState,player:PlayerRecord,command:PlayerCommand,taskId:string,intents:DomainIntents,config:GameConfig)=>Decision|undefined;
export type AdminPlayerCommand=(playerId:string,command:PlayerCommand)=>Decision;
export type AdminScenarioCommand=(scenario:Extract<AdminOperation,{type:'admin-scenario'}>['scenario'])=>Decision;
export interface EngineDomainHandlers {
 player?:Partial<Record<PlayerCommand['type'],PlayerDomainHandler>>;
 admin?(world:WorldState,operation:AdminOperation,intents:DomainIntents,config:GameConfig,requestId:string,playerCommand?:AdminPlayerCommand,scenarioCommand?:AdminScenarioCommand):Decision|undefined;
 initialize?(world:WorldState,intents:DomainIntents,config:GameConfig):boolean;
 campWork?(world:WorldState,config:GameConfig):boolean;
 purchaseArrival?(world:WorldState,player:PlayerRecord,task:MovementTask,intents:DomainIntents,config:GameConfig):void;
 phaseDeadline?(world:WorldState,intents:DomainIntents,config:GameConfig):boolean;
 bleedDeadline?(world:WorldState,intents:DomainIntents,config:GameConfig):boolean;
 task?(world:WorldState,player:PlayerRecord,task:FiniteTask,intents:DomainIntents,config:GameConfig):void;
 combat?(world:WorldState,intents:DomainIntents,config:GameConfig):boolean;
 phaseCompletion?(world:WorldState,intents:DomainIntents,config:GameConfig):boolean;
}
// Reducers may change only their validated candidate and typed intents. No adapter persistence or second queue.
export const emptyDomainIntents=():DomainIntents=>({custodyInserts:[]});


