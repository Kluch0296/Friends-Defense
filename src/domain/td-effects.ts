import type { GameConfig } from './config.js';

export interface TDEffectSource {kind:'burn'|'slow'|'bleed';magnitude:number;createdGameMs:number;expiresGameMs:number}
export interface TDEffectSummary {kind:'burn'|'slow'|'bleed';magnitude:number;remainingGameMs:number}

export function summarizeTDEffects(sources:readonly TDEffectSource[],referenceGameMs:number,config:GameConfig):TDEffectSummary[]{
 const result:TDEffectSummary[]=[];
 // Bleed (level-3 spikes, one per enemy) is outside the burn cap; its remaining time runs to the far expiry it is given (it ends with the enemy).
 for(const kind of ['burn','slow','bleed'] as const){
  const active=sources.filter(source=>source.kind===kind&&source.createdGameMs<=referenceGameMs&&source.expiresGameMs>referenceGameMs);
  if(!active.length)continue;
  const raw=kind==='slow'?active.reduce((strongest,source)=>Math.max(strongest,source.magnitude),0):active.reduce((sum,source)=>sum+source.magnitude,0);
  const magnitude=kind==='burn'?Math.min(raw,config.combat.maxBurnDps):kind==='bleed'?raw:Math.min(raw,config.combat.maxSlow,1-config.combat.minimumSpeedRatio);
  if(magnitude>0)result.push({kind,magnitude,remainingGameMs:Math.max(...active.map(source=>source.expiresGameMs))-referenceGameMs});
 }
 return result;
}
