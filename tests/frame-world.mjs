import {moduleAt} from './helpers.mjs';
const {convertLegacyWorld}=await moduleAt('src/domain/state.ts');
export function frameWorld(legacy,config){
 const w=convertLegacyWorld({...legacy,players:[]},config);
 w.players=legacy.players.map(p=>({...p,lifeState:'alive',recoveryReady:false,bleedDueGameMs:null,hospitalAdmissionWallMs:null,hospitalUntilWallMs:null,eligibleWaveId:w.waveId,excludedWaveId:null,deployedMapId:p.deployed?w.map.id:null,unlocks:['pistol'],achievements:[],reviveCountThisWave:0,cooldowns:{}}));
 return w;
}
