import type {GameEngine} from './engine.js';
import type {AdminSnapshot} from '../shared/contracts.js';
type Status=AdminSnapshot['admin']['discordStatus'];
const coordinators=new WeakMap<GameEngine,(status:Status)=>void>();
export function bindDiscordLifecycle(engine:GameEngine,update:(status:Status)=>void):void {coordinators.set(engine,update);}
// Private diagnostics seam; no world mutation, receipt, publication or extra public engine method.
export function updateDiscordStatus(engine:GameEngine,status:Status):void {coordinators.get(engine)?.(status);}
