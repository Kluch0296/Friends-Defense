// Browser play notices: task-completion messages per player, kept in memory for the browser to poll (the Discord path sends them as DMs).
// Each notice gets a process-wide id; a poll names the last id it has seen and gets only the newer ones of its own player.
export interface PlayNotice {id:number;taskId:string;message:string}
interface EngineNotice {playerId:string;taskId:string;message:string}
export function createPlayNotices(engine:{subscribeTaskNotices?(listener:(n:EngineNotice)=>void):()=>void},options:{perPlayer?:number;players?:number}={}):{list(playerId:string|null,after:number|null):{cursor:number;notices:PlayNotice[]};close():void}{
 const perPlayer=options.perPlayer??20,players=options.players??512;
 let seq=0;const buffers=new Map<string,PlayNotice[]>();
 // Map order is the update order: a player that gets a notice moves to the end, so the first key is the least recently updated one.
 const unsubscribe=engine.subscribeTaskNotices?.(notice=>{
  const list=buffers.get(notice.playerId)??[];buffers.delete(notice.playerId);
  list.push({id:++seq,taskId:notice.taskId,message:notice.message});if(list.length>perPlayer)list.splice(0,list.length-perPlayer);
  buffers.set(notice.playerId,list);
  if(buffers.size>players){const oldest=buffers.keys().next().value;if(oldest!==undefined)buffers.delete(oldest);}
 });
 return {
  list(playerId,after){
   if(playerId===null||after===null)return {cursor:seq,notices:[]};
   // A cursor ahead of this process's counter comes from before a restart: the counter starts again, so the poll replays from zero.
   const from=after>seq?0:after;
   return {cursor:seq,notices:(buffers.get(playerId)??[]).filter(n=>n.id>from).map(n=>({...n}))};
  },
  close(){unsubscribe?.();buffers.clear();},
 };
}
