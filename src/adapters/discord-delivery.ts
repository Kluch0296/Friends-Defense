export type DeliverySurface='dm'|'slash';
export type DeliveryStage='ack'|'reply';
export type DeliveryOutcome='failed'|'timeout'|'cancelled'|'limited';
export interface DeliveryObservation {surface:DeliverySurface;stage:DeliveryStage;outcome:DeliveryOutcome;completedPages:number;plannedPages:number;dispatchReturned:boolean}
export interface DeliveryAggregate extends DeliveryObservation {count:number}
export type DeliveryLogger=(summary:readonly DeliveryAggregate[])=>unknown;
const maximum=Number.MAX_SAFE_INTEGER;
const add=(a:number,b:number)=>Math.min(maximum,a+b);
// Fixed 32 cells, no actor keys, payloads, exception objects or independent timer.
export function observeDelivery(log:DeliveryLogger|undefined,monotonicNow:()=>number){
 const cells:DeliveryAggregate[]=[];for(const surface of ['dm','slash'] as const)for(const stage of ['ack','reply'] as const)for(const outcome of ['failed','timeout','cancelled','limited'] as const)for(const dispatchReturned of [false,true])cells.push({surface,stage,outcome,dispatchReturned,count:0,completedPages:0,plannedPages:0});
 let emitted=false,last=0,closed=false;
 const emit=()=>{try{void Promise.resolve(log?.(cells.filter(c=>c.count>0).map(c=>({...c})))).catch(()=>{});}catch{}};
 return {record(value:DeliveryObservation){
  const cell=cells.find(c=>c.surface===value.surface&&c.stage===value.stage&&c.outcome===value.outcome&&c.dispatchReturned===value.dispatchReturned)!;
  cell.count=add(cell.count,1);cell.completedPages=add(cell.completedPages,value.completedPages);cell.plannedPages=add(cell.plannedPages,value.plannedPages);
  const now=monotonicNow();if(!emitted||Number.isFinite(now)&&now-last>=60000){emitted=true;if(Number.isFinite(now))last=now;emit();}
 },close(){if(closed)return;closed=true;if(cells.some(c=>c.count))emit();}};
}
