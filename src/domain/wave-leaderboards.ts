import type {SettledWaveLeaderboard,WaveContributionCounters,WaveLeaderboardPage,WaveLeaderboardRecord,WorldState} from './state.js';

export function createWaveContributions():WaveContributionCounters {
 return {tdDamage:{},hdDamage:{},hdTaken:{},hdHealing:{},hdCombat:false};
}
function add(bucket:Record<string,number>,playerId:string,amount:number):void {
 if(!(amount>0)||!Number.isFinite(amount))return;
 const total=(bucket[playerId]??0)+amount;if(!Number.isFinite(total)||total>Number.MAX_SAFE_INTEGER)throw new Error('WAVE_LEADERBOARD_OVERFLOW');bucket[playerId]=total;
}
export function recordTDDamage(w:WorldState,playerId:string,amount:number):void {
 const stats=w.waveContributions??(w.waveContributions=createWaveContributions());add(stats.tdDamage,playerId,amount);
}
export function recordHDDamage(w:WorldState,playerId:string,amount:number):void {
 const stats=w.waveContributions??(w.waveContributions=createWaveContributions());stats.hdCombat=true;add(stats.hdDamage,playerId,amount);
}
export function recordHDTaken(w:WorldState,playerId:string,amount:number):void {
 const stats=w.waveContributions??(w.waveContributions=createWaveContributions());stats.hdCombat=true;add(stats.hdTaken,playerId,amount);
}
export function recordHDHealing(w:WorldState,playerId:string,amount:number):void {
 const stats=w.waveContributions??(w.waveContributions=createWaveContributions());add(stats.hdHealing,playerId,amount);
}
/** The hero-defense kills of each squad hero for the flawless achievement. */
export function recordHDKillBy(w:WorldState,playerId:string):void {
 const stats=w.waveContributions??(w.waveContributions=createWaveContributions());add(stats.hdKills??={},playerId,1);
}
/** 9.8 (D1): action XP points of a hero in this wave. Not a leaderboard page and not combat, so it never sets hdCombat. */
export function recordAction(w:WorldState,playerId:string,points:number):void {
 if(!(points>0))return;
 const stats=w.waveContributions??(w.waveContributions=createWaveContributions());add(stats.actions??={},playerId,points);
}
export function markHDCombat(w:WorldState):void {
 const stats=w.waveContributions??(w.waveContributions=createWaveContributions());stats.hdCombat=true;
}
function page(w:WorldState,key:WaveLeaderboardPage['key'],title:string,bucket:Record<string,number>):WaveLeaderboardPage {
 const entries:WaveLeaderboardRecord[]=Object.entries(bucket).filter(([,value])=>value>0).map(([playerId,value])=>({playerId,playerName:w.players.find(player=>player.id===playerId)?.name??'Участник',value}));
 entries.sort((a,b)=>b.value-a.value||(a.playerName<b.playerName?-1:a.playerName>b.playerName?1:a.playerId<b.playerId?-1:a.playerId>b.playerId?1:0));
 return {key,title,entries};
}
export function settleWaveLeaderboard(w:WorldState,waveId:string,wave:number,phaseId:string):SettledWaveLeaderboard {
 const stats=w.waveContributions??createWaveContributions();
 const pages=[page(w,'td-damage','Урон башен',stats.tdDamage)];
 if(stats.hdCombat)pages.push(page(w,'hd-damage','Нанесённый урон',stats.hdDamage),page(w,'hd-taken','Полученный урон',stats.hdTaken),page(w,'hd-healing','Вылечено здоровья',stats.hdHealing));
 return {waveId,wave,phaseId,pages};
}
